import {
  batchSize,
  chatRowCount,
  effectiveSort,
  fallbackChatData,
  DEFAULT_PAGE_SIZE,
  INITIAL_TABLE_STATE,
  MAX_LIST_ROWS,
  listStatus,
  nextListCount,
  nextSort,
  parseFilters,
  parseFormats,
  parseIntAttr,
  parseList,
  parseOrderBy,
  rowsInView,
  tableSnapshot,
  tableView,
  humanize,
  isAbortError,
  type ColumnInfo,
  type DbxClient,
  type Scalar,
  type TableConfig,
  type TableState,
  type TableView,
  type ValueFormat,
  tableCells,
  tableChatData,
  TableRowCache,
  type ChatData,
} from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES, DbxElement } from './base.js';
import { h } from './dom.js';
import { renderRows, renderTable, type RenderTableOptions } from './render-table.js';

const CONFIG_ATTRIBUTES = new Set(['source', 'columns', 'filters', 'order-by', 'page-size', 'status', 'customer', 'column-map']);

/** How far below the visible rows the next batch starts loading. */
const PRELOAD_MARGIN = '200px';

/** What one full load rendered: the rows so far and the elements later batches append to. */
interface ListRender {
  cfg: TableConfig;
  state: TableState;
  client: DbxClient;
  view: TableView;
  options: RenderTableOptions;
  scroll: HTMLElement;
  tbody: HTMLTableSectionElement;
  footer: HTMLElement;
  status: HTMLElement;
  more: HTMLButtonElement;
  sentinel: HTMLElement;
}

/**
 * `<dbx-table source="invoices" columns="invoice_number,customer_name,total_amount" order-by="invoice_date desc"
 *   filters='[{"column":"status","op":"=","value":"Open"}]' page-size="50" formats="total_amount:currency">`
 *
 * Sortable headers (click cycles asc → desc → off) and infinite scrolling: rows load `page-size` at a
 * time as the list scrolls inside its card (a "Load more" button does the same from the keyboard).
 * Row click events (`dbx-row-click`).
 */
export class DbxTable extends DbxElement {
  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'columns', 'filters', 'order-by', 'page-size', 'formats'];
  }

  protected state: TableState = { ...INITIAL_TABLE_STATE };
  /** Rows loaded so far (null before the first load, or while showing an empty or error state). */
  protected lastView: TableView | undefined;
  /** Rows for the list and the chat: one cache, so the rows on screen are the first rows the chat gets. */
  readonly #rows = new TableRowCache();
  /** Client the rows were fetched with; a different one (new `client` or `endpoint`) refetches. */
  #client: unknown;
  /** Set while a sort header reloads: the data is unchanged, so the cached column types stay. */
  #navigating = false;
  /** Set when only presentation changed (heading, theme, locale, currency, formats): the cached rows stay. */
  #restyle = false;
  #list: ListRender | undefined;
  /** The batch being loaded, if any (one at a time); aborted by a full reload. */
  #more: AbortController | undefined;
  #moreError: string | undefined;
  #observer: IntersectionObserver | undefined;

  protected override onAttributeChange(name: string): void {
    if (CONFIG_ATTRIBUTES.has(name)) this.state = { ...INITIAL_TABLE_STATE };
    else if (name !== 'endpoint') this.#restyle = true;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#stopLoadingMore();
    this.#observer?.disconnect();
    this.#observer = undefined;
  }

  /** Current sort (null: the configured default). */
  get tableState(): TableState {
    return { ...this.state };
  }

  /** Load the next batch now (what scrolling near the end does). Resolves once appended or failed. */
  async loadMore(): Promise<void> {
    const list = this.#list;
    if (!list || this.#more || !list.view.hasMore) return;
    // Another client since the list loaded: its rows can't be appended to these; reload instead.
    if (this.getClientInstance() !== list.client) return this.refresh();
    const controller = new AbortController();
    this.#more = controller;
    this.#moreError = undefined;
    this.#renderFooter(list, true);
    try {
      const loaded = list.view.rows.length;
      const got = await this.#rows.get((spec, o) => list.client.query(spec, o), list.cfg, list.state.sort, nextListCount(list.cfg, loaded), controller.signal);
      if (controller.signal.aborted || this.#list !== list) return;
      list.view = tableView(got);
      this.lastView = list.view;
      list.options.selectedIndex = this.selectedIndex(list.view);
      list.tbody.append(...renderRows(list.options, list.view.rows.slice(loaded), loaded));
      this.#updateSnapshot(list);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || this.#list !== list) return;
      this.#moreError = err instanceof Error ? err.message : String(err);
    } finally {
      if (this.#more === controller) this.#more = undefined;
    }
    if (this.#list !== list) return;
    this.#renderFooter(list, false);
    // Still near the end (a short batch, or a list that doesn't fill its area yet): keep going.
    if (!this.#moreError) this.#watch(list);
  }

  protected tableConfig(): TableConfig {
    return {
      source: this.requireAttr('source'),
      columns: parseList(this.attr('columns')),
      filters: parseFilters(this.attr('filters')),
      orderBy: parseOrderBy(this.attr('order-by')),
      pageSize: parseIntAttr(this.attr('page-size'), DEFAULT_PAGE_SIZE, 1, 500),
    };
  }

  protected formats(): Record<string, ValueFormat> | undefined {
    return parseFormats(this.attr('formats'));
  }

  protected labels(): Record<string, string> | undefined {
    return undefined;
  }

  protected hiddenColumns(_cfg: TableConfig): Set<string> | undefined {
    return undefined;
  }

  protected wrapColumns(): Set<string> | undefined {
    return undefined;
  }

  protected renderCell(_column: ColumnInfo, _value: Scalar): Node | null {
    return null;
  }

  protected selectedIndex(_view: TableView): number | undefined {
    return undefined;
  }

  protected onRowClick(row: Record<string, Scalar>, _index: number): void {
    this.dispatchEvent(new CustomEvent('dbx-row-click', { detail: { row }, bubbles: true, composed: true }));
  }

  protected emptyMessage(): string {
    return 'No data';
  }

  protected async load(signal: AbortSignal): Promise<void> {
    this.#stopLoadingMore();
    const prev = this.#list;
    this.#list = undefined;
    this.lastView = undefined;
    const cfg = this.tableConfig();
    const state = this.state;
    const client = this.getClientInstance();
    // The same list reloading (refresh(), a heading or theme change, a new client): reload as many
    // rows as were loaded and keep the scroll position, rather than jumping back to the top. A new
    // sort or configuration starts from the top.
    const same = !this.#navigating && prev && JSON.stringify([prev.cfg, prev.state]) === JSON.stringify([cfg, state]);
    const keep = same ? { rows: prev.view.rows.length, scrollTop: prev.scroll.scrollTop } : undefined;
    // A sort, or a presentation change to the same list, reuses the cached data (re-rendered from the
    // rows already loaded, with no queries). Anything else (refresh(), new filters, a new client or
    // endpoint) may change the data: start over.
    const restyle = this.#restyle && same;
    this.#restyle = false;
    if (!(this.#navigating || restyle) || client !== this.#client) this.#rows.reset();
    this.#navigating = false;
    this.#client = client;
    const got = await this.#rows.get((spec, o) => client.query(spec, o), cfg, state.sort, Math.max(nextListCount(cfg, 0), Math.min(keep?.rows ?? 0, MAX_LIST_ROWS)), signal);
    signal.throwIfAborted();
    const view = tableView(got);
    if (!view.rows.length) {
      this.renderState('empty', this.emptyMessage());
      return;
    }
    this.lastView = view;
    const options: RenderTableOptions = {
      columns: view.columns,
      rows: view.rows,
      formats: this.formats(),
      labels: this.labels(),
      hidden: this.hiddenColumns(cfg),
      wrap: this.wrapColumns(),
      ...this.formatOptions,
      sort: effectiveSort(cfg, state),
      onSort: (column) => {
        this.state = { sort: nextSort(this.state.sort, column) };
        this.#navigating = true;
        void this.refresh();
      },
      onRowClick: (row, i) => this.onRowClick(row, i),
      selectedIndex: this.selectedIndex(view),
      renderCell: (c, v) => this.renderCell(c, v),
      caption: this.attr('heading') ?? this.attr('source'),
    };
    const scroll = renderTable(options);
    const tbody = scroll.querySelector('tbody')!;
    const sentinel = h('div', { class: 'sentinel', 'aria-hidden': 'true' });
    scroll.append(sentinel);
    const status = h('span', { class: 'status', role: 'status' });
    const more = h('button', { type: 'button', class: 'btn', 'data-action': 'more', onclick: () => void this.loadMore() }, 'Load more');
    const footer = h('div', { class: 'footer', part: 'footer' }, status, more);
    const list: ListRender = { cfg, state, client, view, options, scroll, tbody, footer, status, more, sentinel };
    this.#list = list;
    this.#moreError = undefined;
    this.#updateSnapshot(list);
    this.#renderFooter(list, false);
    this.show(scroll, footer);
    if (keep) scroll.scrollTop = keep.scrollTop;
    this.#watch(list);
  }

  /**
   * For the chat: at least the first `pages` batches of rows and every row loaded on screen (same
   * filters and sort), from the cache the list itself reads. Falls back to the rows on screen while
   * nothing is shown or if fetching fails.
   */
  override async chatData(pages: number, signal?: AbortSignal): Promise<ChatData | null> {
    const visible = this.snapshot();
    const list = this.#list;
    if (!visible || !list || !visible.rows.length) return visible ? { snapshot: visible } : null;
    const cfg = list.cfg;
    // A different client (new `client` or `endpoint`) since the list loaded: reload the list through it
    // first, so the list and the chat show the same rows (load() starts the cache over).
    if (this.getClientInstance() !== list.client) {
      await this.refresh();
      signal?.throwIfAborted();
      return this.#list && this.#list.client === this.getClientInstance() ? this.chatData(pages, signal) : this.snapshot() ? { snapshot: this.snapshot()! } : null;
    }
    let got;
    try {
      got = await this.#rows.get((spec, o) => list.client.query(spec, o), cfg, list.state.sort, chatRowCount(pages, batchSize(cfg), list.view.rows.length), signal);
    } catch (err) {
      signal?.throwIfAborted();
      if (isAbortError(err)) throw err;
      const now = this.snapshot();
      return now ? fallbackChatData(now) : null;
    }
    // The list sorted or reloaded while fetching: start again from what is shown now (nothing while
    // it loads). Loading another batch is fine: the rows on screen stay a prefix of the rows fetched.
    if (this.#list !== list || !this.snapshot()) return this.chatData(pages, signal);
    const labels = this.labels();
    const fmt = { formats: this.formats(), labels, hidden: this.hiddenColumns(cfg), ...this.formatOptions };
    const cells = tableCells({ columns: got.columns, rows: got.rows, ...fmt });
    const range = this.#inView(list);
    const inView = range ? { first: range.first, rows: tableCells({ columns: list.view.columns, rows: list.view.rows.slice(range.first, range.end), ...fmt }).rows } : undefined;
    return tableChatData({
      widget: this.localName,
      title: this.attr('heading'),
      columns: cells.columns,
      rows: cells.rows,
      total: got.total,
      hasMore: got.hasMore,
      ...(got.approximate ? { approximate: true } : {}),
      loaded: list.view.rows.length,
      ...(inView ? { inView } : {}),
      sort: effectiveSort(cfg, list.state),
      filters: cfg.filters,
      label: (col) => labels?.[col] ?? humanize(col),
    });
  }

  #updateSnapshot(list: ListRender): void {
    const labels = this.labels();
    const cells = tableCells({ columns: list.view.columns, rows: list.view.rows, formats: this.formats(), labels, hidden: this.hiddenColumns(list.cfg), ...this.formatOptions });
    this.setSnapshot(
      tableSnapshot({
        widget: this.localName,
        title: this.attr('heading'),
        columns: cells.columns,
        rows: cells.rows,
        hasMore: list.view.hasMore,
        limited: list.view.limited,
        total: list.view.total,
        sort: effectiveSort(list.cfg, list.state),
        filters: list.cfg.filters,
        label: (col) => labels?.[col] ?? humanize(col),
      }),
    );
  }

  #renderFooter(list: ListRender, loading: boolean): void {
    const error = this.#moreError;
    list.status.textContent = error ? `Couldn't load more rows: ${error}` : listStatus(list.view, loading);
    list.status.classList.toggle('error', !!error);
    list.more.textContent = error ? 'Retry' : 'Load more';
    list.more.hidden = !list.view.hasMore;
    list.more.disabled = loading;
    // Everything fit in the first batch: nothing to say.
    list.footer.hidden = !error && !loading && !list.view.hasMore && !list.view.limited && list.view.rows.length <= batchSize(list.cfg);
  }

  /** Load the next batch when the end of the list comes within PRELOAD_MARGIN of view. */
  #watch(list: ListRender): void {
    this.#observer?.disconnect();
    this.#observer = undefined;
    if (!list.view.hasMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && this.#list === list) void this.loadMore();
      },
      { root: observerRoot(list.scroll), rootMargin: `0px 0px ${PRELOAD_MARGIN} 0px` },
    );
    observer.observe(list.sentinel);
    this.#observer = observer;
  }

  /** The rows scrolled into view (below the sticky header), if laid out. */
  #inView(list: ListRender): { first: number; end: number } | null {
    try {
      const area = list.scroll.getBoundingClientRect();
      const header = list.scroll.querySelector('thead')?.getBoundingClientRect();
      // Clipped to the window too: an area taller than the window (no height limit), or one scrolled
      // partly off the page, shows only what is inside both.
      const top = Math.max(header && header.bottom > area.top ? header.bottom : area.top, 0);
      const bottom = Math.min(area.bottom, window.innerHeight || area.bottom);
      return rowsInView({ top, bottom }, Array.from(list.tbody.querySelectorAll(':scope > tr'), (r) => r.getBoundingClientRect()));
    } catch {
      return null; // only an extra for the chat: never worth failing it
    }
  }

  #stopLoadingMore(): void {
    this.#more?.abort();
    this.#more = undefined;
  }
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
