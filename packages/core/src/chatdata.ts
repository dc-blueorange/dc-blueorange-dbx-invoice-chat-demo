import { CHAT_LIMITS, conversationBytes, describeFilter, limitSnapshots, type Cell, type ChatTurn, type WidgetSnapshot } from './chat.js';
import type { ColumnInfo, Filter, OrderBy, QueryResult, QuerySpec, Scalar } from './types.js';
import { isIdentifier } from './validate.js';
import { DEFAULT_PAGE_SIZE, tableSpec, type TableConfig } from './viewmodel.js';

/**
 * Data the chat sends beyond the visible page.
 *
 * A paged table shows one page, but answers should not be limited to it: when a question is asked,
 * each paged table supplies its first `pages` pages (same filters and sort as on screen), fetched
 * through the normal query route in chunks and cached, so follow-up questions don't re-query.
 * The /chat route itself still never runs a query.
 */

/** Pages each paged table sends to the chat at first, and how many more each "fetch more" adds. */
export const CHAT_PAGES = 20;
/** Rows per query when fetching chat data (kept under the server's default 1,000-row cap). */
export const CHAT_FETCH_CHUNK = 500;

/** How much of a table's data the chat was given. */
export interface ChatCoverage {
  /** Widget title (or kind) as shown in the chat's note. */
  title: string;
  /** Rows provided to the chat (after any trimming to the request budget). */
  included: number;
  /** Rows that exist with the table's filters, when known. */
  total: number | null;
  /** True when every row was provided. */
  complete: boolean;
  /** True when rows were dropped to fit the request budget (fetching more would not help). */
  trimmed?: boolean;
  /** True when fetching the rows failed and only the page on screen was sent ("fetch more" retries). */
  failed?: boolean;
  /** True when the server's row limit stopped the fetch (fetching more would not help). */
  capped?: boolean;
}

/** What one widget contributes to a chat question. */
export interface ChatData {
  snapshot: WidgetSnapshot;
  /** Set by paged tables. */
  coverage?: ChatCoverage;
  /**
   * The summary for when only the first `rows` rows are kept (after trimming to the budget), and
   * whether the `onScreen` entry is sent alongside.
   */
  summaryFor?: (rows: number, onScreenListed: boolean) => string;
  /** The rows on screen, exactly as displayed, for sending as their own entry when needed. */
  onScreen?: WidgetSnapshot;
  /**
   * True when the rows on screen differ from the matching slice of `snapshot.rows` (rows that tie on
   * the sort can come back in another order), so `onScreen` is sent whenever there is room.
   */
  onScreenDiffers?: boolean;
  /** Rows of `snapshot.rows` needed to cover the page on screen; if trimming keeps fewer, `onScreen` is sent. */
  visibleEnd?: number;
}

export type QueryFn = (spec: QuerySpec, opts?: { signal?: AbortSignal }) => Promise<QueryResult>;

export interface TableRows {
  columns: ColumnInfo[];
  rows: Scalar[][];
  /** Rows matching the table's filters, when known. */
  total: number | null;
  /** More rows exist beyond `rows`. */
  hasMore: boolean;
  /** The server's row limit stopped the fetch short of the rows asked for, so asking for more won't help. */
  capped?: boolean;
}

/**
 * Column types that sort reliably, so can be tie-breakers. An allowlist: anything else (ARRAY, MAP,
 * STRUCT, BINARY, VARIANT, INTERVAL, GEOGRAPHY, GEOMETRY, types added later) stays out of ORDER BY.
 */
const SORTABLE = /^(TINYINT|SMALLINT|INT|INTEGER|BIGINT|LONG|SHORT|BYTE|FLOAT|DOUBLE|REAL|DECIMAL|DEC|NUMERIC|STRING|VARCHAR|CHAR|BOOLEAN|DATE|TIMESTAMP|TIMESTAMP_NTZ|TIMESTAMP_LTZ)(?![A-Z_])/i;

/**
 * A table's rows from the top, for the chat: fetched in chunks of `CHAT_FETCH_CHUNK`, kept between
 * questions, and extended (not re-fetched) when more are asked for. A different source, columns,
 * filters or sort, or a `reset()` (the table reloaded), starts over.
 *
 * Chunks are separate LIMIT/OFFSET queries, so the sort is made total: after the table's own sort,
 * every other column is added as a tie-breaker. Otherwise rows that tie on the sort column could be
 * returned in a different order by each query, and chunk edges would repeat or skip rows.
 *
 * When a column can't be a tie-breaker (a type that doesn't sort, or a name the query validator
 * rejects), the order may not be total, so chunks could still repeat or skip rows. Such a table is
 * fetched in a single query from the top each time instead (one result has one order), up to the
 * server's row limit; `capped` reports when that limit stopped it.
 */
export class TableRowCache {
  #epoch = 0;
  #key: string | undefined;
  #order: OrderBy[] | undefined;
  #columns: ColumnInfo[] = [];
  #rows: Scalar[][] = [];
  #done = false;
  #total: number | null = null;
  #totalKnown = false;
  /** Fetch with one query from the top (the order can't be made total, so chunks could overlap). */
  #single = false;
  /** The server's row limit cut a single-query fetch short. */
  #capped = false;
  /** Calls run one at a time, so overlapping requests (prefetch + question) never interleave appends. */
  #queue: Promise<unknown> = Promise.resolve();

  /** Forget the cached rows (call when the table reloads: refresh, new client or endpoint). */
  reset(): void {
    this.#epoch++;
  }

  get(query: QueryFn, cfg: TableConfig, sort: OrderBy | null, count: number, signal?: AbortSignal): Promise<TableRows> {
    const run = this.#queue.catch(() => undefined).then(() => this.#get(query, cfg, sort, count, signal));
    this.#queue = run;
    return run;
  }

  async #get(query: QueryFn, cfg: TableConfig, sort: OrderBy | null, count: number, signal?: AbortSignal): Promise<TableRows> {
    signal?.throwIfAborted();
    const base = tableSpec(cfg, { sort, page: 0 });
    delete base.limit;
    delete base.offset;
    const key = `${this.#epoch}|${JSON.stringify(base)}`;
    if (key !== this.#key) {
      this.#key = key;
      this.#order = undefined;
      this.#columns = [];
      this.#rows = [];
      this.#done = false;
      this.#total = null;
      this.#totalKnown = false;
      this.#single = false;
      this.#capped = false;
    }
    const totalPromise = this.#totalKnown ? null : countRows(query, base, signal);
    totalPromise?.catch(() => undefined); // awaited below; don't report it unhandled if a row fetch throws first
    if (!this.#order && !this.#done && this.#rows.length <= count) {
      // Learn the column types (one row) to build the tie-breakers: unsortable types (MAP, VARIANT, …)
      // must stay out of ORDER BY whether or not the table lists its columns.
      const columns = (await query({ ...base, limit: 1 }, { signal })).columns;
      signal?.throwIfAborted();
      // Only names the query validator accepts (a column like "Amount USD" would fail every chunk).
      const names = columns.filter((c) => SORTABLE.test(c.type.trim()) && isIdentifier(c.name)).map((c) => c.name);
      const sorted = base.orderBy ?? [];
      const ties = names.filter((n) => !sorted.some((o) => o.column === n)).map((column) => ({ column, dir: 'asc' as const }));
      this.#order = [...sorted, ...ties].slice(0, 100);
      // A column left out of the tie-breakers may be all that tells two rows apart.
      this.#single = names.length < columns.length || sorted.length + ties.length > 100;
    }
    if (this.#single && !this.#done && !this.#capped && this.#rows.length <= count) {
      // One query from the top, replacing what was fetched before.
      const limit = count + 1;
      const res = await query({ ...base, ...(this.#order?.length ? { orderBy: this.#order } : {}), limit }, { signal });
      signal?.throwIfAborted();
      this.#columns = res.columns;
      this.#rows = res.rows;
      if (res.truncated && res.rows.length < limit) this.#capped = true;
      else if (res.rows.length < limit) this.#done = true;
    }
    while (!this.#single && !this.#done && this.#rows.length <= count) {
      // One row beyond `count` tells whether more exist.
      const limit = Math.min(CHAT_FETCH_CHUNK, count + 1 - this.#rows.length);
      const res = await query({ ...base, ...(this.#order?.length ? { orderBy: this.#order } : {}), limit, offset: this.#rows.length }, { signal });
      signal?.throwIfAborted();
      this.#columns = res.columns;
      this.#rows.push(...res.rows);
      if (res.rows.length === 0 || (res.rows.length < limit && !res.truncated)) this.#done = true;
    }
    if (totalPromise) {
      this.#total = await totalPromise;
      // A failed count (null) is retried on the next call rather than leaving the total unknown.
      this.#totalKnown = this.#total !== null;
    }
    if (this.#done) this.#total = this.#rows.length;
    return {
      columns: this.#columns,
      rows: this.#rows.slice(0, count),
      total: this.#total,
      hasMore: this.#rows.length > count || (this.#capped && !this.#done),
      ...(this.#capped && this.#rows.length <= count ? { capped: true } : {}),
    };
  }
}

/** COUNT(*) with the table's filters; null if the count query fails (coverage then shows no total). */
async function countRows(query: QueryFn, base: QuerySpec, signal?: AbortSignal): Promise<number | null> {
  try {
    const res = await query({ source: base.source, ...(base.filters ? { filters: base.filters } : {}), aggregates: [{ fn: 'count', as: 'n' }] }, { signal });
    const n = res.rows[0]?.[0];
    return typeof n === 'number' ? n : typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

const fmtInt = (n: number) => n.toLocaleString('en-US');

/** A paged table's chat snapshot: the rows provided from the top, plus what is on screen. */
export function tableChatData(opts: {
  widget: string;
  title?: string;
  columns: string[];
  rows: Cell[][];
  total: number | null;
  hasMore: boolean;
  /** The server's row limit stopped the fetch (TableRows.capped). */
  capped?: boolean;
  /** Visible page (0-based) and page size, to tell the model what the user is looking at. */
  page: number;
  pageSize?: number;
  /**
   * The rows on screen, formatted as displayed (same columns). Sent as their own entry if they differ
   * from the provided slice, or if trimming drops them from it.
   */
  visibleRows?: Cell[][];
  sort?: OrderBy | null;
  filters?: Filter[];
  label?: (column: string) => string;
}): ChatData {
  const label = opts.label ?? ((c: string) => c);
  const pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
  const all = opts.rows.length;
  const title = opts.title || opts.widget;
  const first = opts.page * pageSize;
  const visible = opts.visibleRows;
  // The screen shows exactly rows first..first+k of what was provided: say so by range, no extra entry.
  const matches = !visible || JSON.stringify(opts.rows.slice(first, first + visible.length)) === JSON.stringify(visible);
  const onScreenTitle = `${title} (on screen)`;
  const summaryFor = (n: number, onScreenListed: boolean): string => {
    const more = opts.hasMore || n < all;
    const total = opts.hasMore ? opts.total : all;
    const parts: string[] = [];
    if (!n) parts.push(all ? 'No rows provided.' : 'No rows.');
    else if (!more) parts.push(`All ${fmtInt(n)} row${n === 1 ? '' : 's'} provided.`);
    else
      parts.push(
        total !== null
          ? `Rows 1–${fmtInt(n)} of ${fmtInt(total)} provided, in the sort order below; the other ${fmtInt(Math.max(0, total - n))} rows were not provided.`
          : `Rows 1–${fmtInt(n)} provided, in the sort order below; more rows exist that were not provided.`,
      );
    if (all && onScreenListed) parts.push(`The rows on screen (page ${opts.page + 1}) are listed separately as "${onScreenTitle}".`);
    else if (all) {
      // The rows actually on screen: a last page can be short.
      const shown = visible ? visible.length : Math.max(1, Math.min(pageSize, opts.hasMore ? pageSize : all - first));
      const last = first + shown;
      const partly = more && n && last > n ? ', not all of which were provided' : '';
      const order = matches ? '' : '; rows that tie on the sort may be shown in another order';
      parts.push(`On screen: page ${opts.page + 1} (rows ${fmtInt(first + 1)}–${fmtInt(last)}${order})${partly}.`);
    }
    if (opts.sort) parts.push(`Sorted by ${label(opts.sort.column)} ${opts.sort.dir === 'desc' ? 'descending' : 'ascending'}.`);
    if (opts.filters?.length) parts.push(`Filtered: ${opts.filters.map((f) => describeFilter(f, label)).join('; ')}.`);
    return parts.join(' ');
  };
  const capped = !!opts.capped && opts.hasMore;
  return {
    snapshot: { widget: opts.widget, ...(opts.title ? { title: opts.title } : {}), summary: summaryFor(all, !matches), columns: opts.columns, rows: opts.rows },
    coverage: { title, included: all, total: opts.hasMore ? opts.total : all, complete: !opts.hasMore, ...(capped ? { capped } : {}) },
    summaryFor,
    ...(visible && all
      ? {
          onScreen: {
            widget: opts.widget,
            title: onScreenTitle,
            summary: `The ${fmtInt(visible.length)} row${visible.length === 1 ? '' : 's'} on screen now (page ${opts.page + 1}), in the order displayed. Some or all of them can also appear in "${title}"${matches ? '' : ', at another position where rows tie on the sort'}.`,
            columns: opts.columns,
            rows: visible,
          },
          onScreenDiffers: !matches,
          visibleEnd: first + visible.length,
        }
      : {}),
  };
}

/** A table whose rows couldn't be fetched: only its page on screen is sent, and the note says so. */
export function fallbackChatData(snapshot: WidgetSnapshot): ChatData {
  const note = 'Only the rows on screen were provided: loading more rows for the chat failed.';
  return {
    snapshot: { ...snapshot, summary: snapshot.summary ? `${snapshot.summary} ${note}` : note },
    coverage: { title: snapshot.title || snapshot.widget, included: snapshot.rows.length, total: null, complete: false, failed: true },
  };
}

/** Rows a paged table fetches for the chat: `pages` pages, and at least through the page on screen. */
export function chatRowCount(pages: number, pageSize: number | undefined, page = 0): number {
  const size = pageSize ?? DEFAULT_PAGE_SIZE;
  return Math.min(CHAT_LIMITS.rowsPerWidget, Math.max(Math.max(1, pages) * size, (page + 1) * size));
}

/** True when the page on screen lies beyond what a paged table can send (the per-widget row cap). */
export function visiblePageBeyondChatRows(page: number, pageSize: number | undefined): boolean {
  return (page + 1) * (pageSize ?? DEFAULT_PAGE_SIZE) > CHAT_LIMITS.rowsPerWidget;
}

/**
 * The request context for a question, trimmed to budget, with coverage updated to what was kept.
 * `widgets` counts widgets (a table's separate on-screen entry is not another widget).
 *
 * A table's on-screen entry is sent when its rows differ from the provided slice, or when trimming
 * cut the provided rows short of the page on screen; either way only while the widget cap leaves
 * room after every widget's own entry.
 */
export function chatContext(items: ChatData[], question: string, history: ChatTurn[]): { context: WidgetSnapshot[]; coverage: ChatCoverage[]; widgets: number } {
  const reserved = conversationBytes(question, history);
  const listed = items.map((d) => !!d.onScreen && !!d.onScreenDiffers);
  // On-screen entries never take a widget's place under the entry cap.
  let room = Math.max(0, CHAT_LIMITS.widgets - items.length);
  listed.forEach((on, i) => {
    if (!on) return;
    if (room > 0) room--;
    else listed[i] = false;
  });

  let at: number[] = [];
  let context: WidgetSnapshot[] = [];
  const kept = (i: number) => (at[i]! < context.length ? context[at[i]!]!.rows.length : 0);
  // Adding an on-screen entry can trim others further, so repeat until nothing more is added.
  for (;;) {
    const flat: WidgetSnapshot[] = [];
    at = [];
    items.forEach((d, i) => {
      at.push(flat.length);
      flat.push(d.snapshot);
      if (listed[i]) flat.push(d.onScreen!);
    });
    context = limitSnapshots(flat, reserved);
    let added = false;
    items.forEach((d, i) => {
      if (listed[i] || !d.onScreen || room <= 0 || at[i]! >= context.length) return;
      if (kept(i) < (d.visibleEnd ?? 0)) {
        listed[i] = true;
        room--;
        added = true;
      }
    });
    if (!added) break;
  }

  const coverage: ChatCoverage[] = [];
  let widgets = 0;
  items.forEach((d, i) => {
    const idx = at[i]!;
    const sent = idx < context.length;
    if (sent) widgets++;
    if (!d.coverage) return;
    const n = kept(i);
    const trimmed = n < d.coverage.included;
    const screen = listed[i]! && idx + 1 < context.length;
    // Restate which rows were provided (so the model never cites more rows than it was given) and
    // where the rows on screen are.
    if (sent && d.summaryFor && (trimmed || screen !== !!d.onScreenDiffers)) {
      const summary = d.summaryFor(n, screen) + (trimmed ? ' (Trimmed to fit the request size.)' : '');
      context[idx] = { ...context[idx]!, summary: summary.slice(0, CHAT_LIMITS.textChars) };
    }
    coverage.push({ ...d.coverage, included: n, complete: d.coverage.complete && !trimmed, ...(trimmed ? { trimmed } : {}) });
  });
  return { context, coverage, widgets };
}

/** The chat's note under the conversation, and whether "fetch more" can add data. */
export function coverageNote(widgets: number, coverage: ChatCoverage[]): { text: string; canFetchMore: boolean } {
  let text = `Answers use data from ${widgets} widget${widgets === 1 ? '' : 's'} on this page.`;
  const partial = coverage.filter((c) => !c.complete);
  if (partial.length) {
    const each = partial.map((c) =>
      c.failed
        ? `${c.title}: on-screen rows only (couldn't load more)`
        : `${c.title}: ${fmtInt(c.included)}${c.total !== null ? ` of ${fmtInt(c.total)}` : '+'} rows${c.trimmed ? ' (trimmed to fit)' : c.capped ? ' (server row limit)' : ''}`,
    );
    text += ` ${each.join('; ')}.`;
  }
  // Nothing more fits once a table was trimmed to the budget or reached the per-widget or server row
  // cap. A failed fetch can be retried.
  return { text, canFetchMore: partial.some((c) => c.failed || (!c.trimmed && !c.capped && c.included < CHAT_LIMITS.rowsPerWidget)) };
}

