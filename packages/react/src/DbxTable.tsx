import {
  batchSize,
  chatRowCount,
  effectiveSort,
  DEFAULT_PAGE_SIZE,
  INITIAL_TABLE_STATE,
  isAbortError,
  listStatus,
  nextListCount,
  nextSort,
  parseOrderBy,
  emptySnapshot,
  humanize,
  rowsInView,
  tableCells,
  tableSnapshot,
  tableView,
  tableChatData,
  TableRowCache,
  type ColumnInfo,
  type DbxClient,
  type Filter,
  type OrderBy,
  type Scalar,
  type TableConfig,
  type TableState,
  type TableView,
  type ValueFormat,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useDbxClient, useDbxSnapshot, type ChatDataProvider } from './context.js';
import { DataTable } from './DataTable.js';
import { Frame, StateMessage, useSpec, type CommonProps } from './frame.js';

/** How far below the visible rows the next batch starts loading. */
const PRELOAD_MARGIN = '200px';

export interface DbxTableProps extends CommonProps {
  source: string;
  columns?: string[];
  filters?: Filter[];
  /** Default sort: "col desc, other" or OrderBy[]. */
  orderBy?: string | OrderBy[];
  /** Rows loaded per batch as the list scrolls (default 50). */
  pageSize?: number;
  formats?: Record<string, ValueFormat>;
  labels?: Record<string, string>;
  onRowClick?: (row: Record<string, Scalar>) => void;
}

export interface TableBodyProps extends CommonProps {
  config: TableConfig;
  formats?: Record<string, ValueFormat>;
  labels?: Record<string, string>;
  hidden?: Set<string>;
  wrap?: Set<string>;
  emptyMessage?: string;
  onRowClick?: (row: Record<string, Scalar>) => void;
  isSelected?: (row: Scalar[], columns: ColumnInfo[]) => boolean;
  renderCell?: (column: ColumnInfo, value: Scalar) => ReactNode | undefined;
  configError?: Error | null;
  /** Widget kind reported to <DbxChat> (default "dbx-table"). */
  widget?: string;
}

/** What the list shows for one config, sort and client. */
interface ListData {
  key: string;
  view?: TableView;
  error?: Error;
  /** The first batch is loading (a previous list's rows may still be shown, dimmed). */
  loading: boolean;
  /** Another batch is loading. */
  more: boolean;
  moreError?: string;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Shared infinite-scrolling, sortable table used by DbxTable and DbxInvoiceList. */
export function ListTable({ config, formats, labels, hidden, wrap, emptyMessage = 'No data', onRowClick, isSelected, renderCell, configError, widget = 'dbx-table', ...common }: TableBodyProps) {
  // The sort is tied to the configuration: a new config starts again unsorted, from the top.
  const configKey = JSON.stringify(config);
  const [stored, setStored] = useState<{ key: string; state: TableState }>({ key: configKey, state: INITIAL_TABLE_STATE });
  const state = stored.key === configKey ? stored.state : INITIAL_TABLE_STATE;
  const sort = effectiveSort(config, state);
  const client = useDbxClient();

  // One cache for the list and the chat: the rows on screen are always the first rows the chat gets.
  const cacheRef = useRef<TableRowCache>(null as unknown as TableRowCache);
  if (!cacheRef.current) cacheRef.current = new TableRowCache();
  const cache = cacheRef.current;
  const listKey = `${configKey}|${JSON.stringify(state.sort)}`;
  const [list, setList] = useState<ListData>({ key: '', loading: true, more: false });
  const listRef = useRef(list);
  listRef.current = list;
  /** The current list's config, sort, client and abort controller (aborted when it is replaced). */
  const current = useRef<{ key: string; config: TableConfig; sort: OrderBy | null; client: DbxClient; controller: AbortController } | null>(null);
  const loadedClient = useRef<DbxClient | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (configError) return;
    // A new client (or endpoint) fetches from scratch; new filters or sort start a new list anyway.
    if (loadedClient.current !== client) cache.reset();
    loadedClient.current = client;
    const controller = new AbortController();
    const cur = { key: listKey, config, sort: state.sort, client, controller };
    current.current = cur;
    setList((s) => ({ key: listKey, view: s.view, loading: true, more: false }));
    cache
      .get((spec, o) => client.query(spec, o), config, state.sort, nextListCount(config, 0), controller.signal)
      .then((got) => {
        if (controller.signal.aborted) return;
        setList({ key: listKey, view: tableView(got), loading: false, more: false });
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setList({ key: listKey, error: err instanceof Error ? err : new Error(String(err)), loading: false, more: false });
      });
    return () => controller.abort();
    // `listKey` covers config and sort.
  }, [listKey, client, configError]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Load the next batch (scrolling near the end, or the Load more button). One at a time. */
  const loadMore = useCallback(() => {
    const cur = current.current;
    const l = listRef.current;
    if (!cur || l.key !== cur.key || l.loading || l.more || !l.view?.hasMore) return;
    const loaded = l.view.rows.length;
    listRef.current = { ...l, more: true, moreError: undefined };
    setList((s) => (s.key === cur.key ? { ...s, more: true, moreError: undefined } : s));
    cache
      .get((spec, o) => cur.client.query(spec, o), cur.config, cur.sort, nextListCount(cur.config, loaded), cur.controller.signal)
      .then((got) => {
        if (cur.controller.signal.aborted) return;
        setList((s) => (s.key === cur.key ? { ...s, view: tableView(got), more: false } : s));
      })
      .catch((err: unknown) => {
        if (cur.controller.signal.aborted || isAbortError(err)) return;
        setList((s) => (s.key === cur.key ? { ...s, more: false, moreError: message(err) } : s));
      });
  }, [cache]);

  // Watch the end of the list; re-created after every batch, so a list that doesn't fill its area
  // yet keeps loading (a new observer reports the sentinel's current state straight away).
  const view = list.view;
  const canLoad = !!view?.hasMore && !list.loading && !list.more && !list.moreError;
  useEffect(() => {
    const root = scrollRef.current;
    const target = sentinelRef.current;
    if (!canLoad || !root || !target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore();
      },
      { root: observerRoot(root), rootMargin: `0px 0px ${PRELOAD_MARGIN} 0px` },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [canLoad, view, loadMore]);

  // The provider for what is on screen now (null while loading), so one that started fetching before
  // the user sorted or the list reloaded can hand over instead of describing the old list.
  const currentChat = useRef<ChatDataProvider | null>(null);
  let chatData: ChatDataProvider | undefined;

  let body: ReactNode;
  let snapshot: WidgetSnapshot | null = null;
  const fmt = { formats, labels, hidden, locale: common.locale, currency: common.currency };
  if (configError) body = <StateMessage kind="error">{configError.message}</StateMessage>;
  else if (list.error) body = <StateMessage kind="error">{list.error.message}</StateMessage>;
  else if (!view) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else if (!view.rows.length) {
    body = <StateMessage kind="empty">{emptyMessage}</StateMessage>;
    snapshot = emptySnapshot(widget, common.heading, emptyMessage);
  } else {
    const cells = tableCells({ columns: view.columns, rows: view.rows, ...fmt });
    const label = (col: string) => labels?.[col] ?? humanize(col);
    snapshot = tableSnapshot({ widget, title: common.heading, columns: cells.columns, rows: cells.rows, hasMore: view.hasMore, limited: view.limited, total: view.total, sort, filters: config.filters, label });
    const shown = view;
    const provider: ChatDataProvider = async (pages, signal) => {
      const cur = current.current!;
      const got = await cache.get((spec, o) => cur.client.query(spec, o), cur.config, cur.sort, chatRowCount(pages, batchSize(cur.config), shown.rows.length), signal);
      // Re-rendered while fetching (sorted, reloaded, another batch loaded): start again from the
      // current render (the rows are still cached).
      const now = currentChat.current;
      if (now !== provider) return now ? now(pages, signal) : null;
      const all = tableCells({ columns: got.columns, rows: got.rows, ...fmt });
      const range = inView(scrollRef.current);
      const visible = range ? { first: range.first, rows: tableCells({ columns: shown.columns, rows: shown.rows.slice(range.first, range.end), ...fmt }).rows } : undefined;
      return tableChatData({
        widget,
        title: common.heading,
        columns: all.columns,
        rows: all.rows,
        total: got.total,
        hasMore: got.hasMore,
        ...(got.approximate ? { approximate: true } : {}),
        loaded: shown.rows.length,
        ...(visible ? { inView: visible } : {}),
        sort,
        filters: config.filters,
        label,
      });
    };
    chatData = provider;
    const selectedIndex = isSelected ? view.rows.findIndex((r) => isSelected(r, view.columns)) : -1;
    const status = list.moreError ? `Couldn't load more rows: ${list.moreError}` : listStatus(view, list.more);
    // Everything fit in the first batch: nothing to say.
    const quiet = !list.moreError && !list.more && !view.hasMore && !view.limited && view.rows.length <= batchSize(config);
    body = (
      <>
        <DataTable
          columns={view.columns}
          rows={view.rows}
          formats={formats}
          labels={labels}
          hidden={hidden}
          wrap={wrap}
          locale={common.locale}
          currency={common.currency}
          sort={sort}
          onSort={(column) => setStored((prev) => ({ key: configKey, state: { sort: nextSort((prev.key === configKey ? prev.state : INITIAL_TABLE_STATE).sort, column) } }))}
          onRowClick={onRowClick ? (row) => onRowClick(row) : undefined}
          selectedIndex={selectedIndex < 0 ? undefined : selectedIndex}
          renderCell={renderCell}
          caption={common.heading ?? config.source}
          scrollRef={scrollRef}
          after={<div ref={sentinelRef} className="dbx-sentinel" aria-hidden="true" />}
        />
        <div className="dbx-footer" hidden={quiet}>
          <span className={`dbx-status${list.moreError ? ' dbx-status-error' : ''}`} role="status">
            {status}
          </span>
          {view.hasMore ? (
            <button type="button" className="dbx-btn" data-action="more" disabled={list.more || list.loading} onClick={loadMore}>
              {list.moreError ? 'Retry' : 'Load more'}
            </button>
          ) : null}
        </div>
      </>
    );
  }
  // While a new list loads the previous rows are still on screen (dimmed), but they belong to the old
  // sort, filters or props: report nothing until the new rows arrive.
  // Invalid props never load: the error shown is final, not a stale list.
  const busy = !configError && (list.loading || list.key !== listKey);
  currentChat.current = !busy && snapshot?.rows.length ? (chatData ?? null) : null;
  useDbxSnapshot(busy ? null : snapshot, snapshot?.rows.length ? chatData : undefined);
  return (
    <Frame {...common} busy={busy}>
      {body}
    </Frame>
  );
}

/** The rows scrolled into view (below the sticky header), if laid out. */
function inView(scroll: HTMLDivElement | null): { first: number; end: number } | null {
  if (!scroll) return null;
  try {
    const area = scroll.getBoundingClientRect();
    const header = scroll.querySelector('thead')?.getBoundingClientRect();
    // Clipped to the window too: an area taller than the window (no height limit), or one scrolled
    // partly off the page, shows only what is inside both.
    const top = Math.max(header && header.bottom > area.top ? header.bottom : area.top, 0);
    const bottom = Math.min(area.bottom, window.innerHeight || area.bottom);
    return rowsInView({ top, bottom }, Array.from(scroll.querySelectorAll('tbody > tr'), (r) => r.getBoundingClientRect()));
  } catch {
    return null; // only an extra for the chat: never worth failing it
  }
}

/** Sortable table over a source that loads more rows as it scrolls. */
export function DbxTable({ source, columns, filters, orderBy, pageSize, formats, labels, onRowClick, ...common }: DbxTableProps) {
  const { value: config, error } = useSpec<TableConfig>(
    () => ({
      source,
      columns,
      filters,
      orderBy: typeof orderBy === 'string' ? parseOrderBy(orderBy) : orderBy,
      pageSize: pageSize ?? DEFAULT_PAGE_SIZE,
    }),
    [source, columns, filters, orderBy, pageSize],
  );
  return (
    <ListTable
      {...common}
      config={config ?? { source }}
      configError={error}
      formats={formats}
      labels={labels}
      onRowClick={onRowClick}
    />
  );
}

/**
 * The scroll area when its height is limited (it scrolls once full), else the viewport: an area
 * that grows with its rows (`--dbx-table-max-height: none`) would always show its end and load
 * every row; against the viewport, rows load as the page scrolls instead.
 */
function observerRoot(scroll: HTMLElement): HTMLElement | null {
  try {
    return getComputedStyle(scroll).maxHeight === 'none' ? null : scroll;
  } catch {
    return scroll;
  }
}
