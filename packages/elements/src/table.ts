import {
  chatRowCount,
  fallbackChatData,
  visiblePageBeyondChatRows,
  DEFAULT_PAGE_SIZE,
  INITIAL_TABLE_STATE,
  nextSort,
  parseFilters,
  parseFormats,
  parseIntAttr,
  parseList,
  parseOrderBy,
  tableSnapshot,
  tableSpec,
  tableView,
  humanize,
  isAbortError,
  type ColumnInfo,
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
import { renderTable } from './render-table.js';

const CONFIG_ATTRIBUTES = new Set(['source', 'columns', 'filters', 'order-by', 'page-size', 'status', 'customer', 'column-map']);

/**
 * `<dbx-table source="invoices" columns="invoice_number,customer_name,total_amount" order-by="invoice_date desc"
 *   filters='[{"column":"status","op":"=","value":"Open"}]' page-size="25" formats="total_amount:currency">`
 *
 * Sortable headers (click cycles asc → desc → off), pagination, row click events (`dbx-row-click`).
 */
export class DbxTable extends DbxElement {
  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'columns', 'filters', 'order-by', 'page-size', 'formats'];
  }

  protected state: TableState = { ...INITIAL_TABLE_STATE };
  protected lastView: TableView | undefined;
  readonly #chatRows = new TableRowCache();
  /** Client the chat rows were fetched with; a different one (new `client` or `endpoint`) refetches. */
  #chatClient: unknown;
  /** Set while the pager or a sort header reloads: the data is unchanged, so the chat rows stay cached. */
  #navigating = false;

  protected override onAttributeChange(name: string): void {
    if (CONFIG_ATTRIBUTES.has(name)) this.state = { ...INITIAL_TABLE_STATE };
  }

  /** Current sort and page. */
  get tableState(): TableState {
    return { ...this.state };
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
    const cfg = this.tableConfig();
    const formats = this.formats();
    // A reload other than paging or sorting (refresh(), new filters or endpoint) may change the data:
    // the chat refetches. New filters or sort start a new cache anyway; paging keeps it.
    if (!this.#navigating) this.#chatRows.reset();
    this.#navigating = false;
    const result = await this.query(tableSpec(cfg, this.state), signal);
    const view = tableView(result, cfg, this.state);
    this.lastView = view;
    if (view.empty && !view.hasPrev) {
      this.renderState('empty', this.emptyMessage());
      return;
    }
    const table = renderTable({
      columns: view.columns,
      rows: view.rows,
      formats,
      labels: this.labels(),
      hidden: this.hiddenColumns(cfg),
      wrap: this.wrapColumns(),
      ...this.formatOptions,
      sort: this.state.sort ?? cfg.orderBy?.[0] ?? null,
      onSort: (column) => {
        this.state = { sort: nextSort(this.state.sort, column), page: 0 };
        this.#navigating = true;
        void this.refresh();
      },
      onRowClick: (row, i) => this.onRowClick(row, i),
      selectedIndex: this.selectedIndex(view),
      renderCell: (c, v) => this.renderCell(c, v),
      caption: this.attr('heading') ?? this.attr('source'),
    });
    const labels = this.labels();
    const cells = tableCells({ columns: view.columns, rows: view.rows, formats, labels, hidden: this.hiddenColumns(cfg), ...this.formatOptions });
    this.setSnapshot(
      tableSnapshot({
        widget: this.localName,
        title: this.attr('heading'),
        columns: cells.columns,
        rows: cells.rows,
        page: view.page,
        pageSize: cfg.pageSize ?? DEFAULT_PAGE_SIZE,
        hasMore: view.hasMore,
        sort: this.state.sort ?? cfg.orderBy?.[0] ?? null,
        filters: cfg.filters,
        label: (col) => labels?.[col] ?? humanize(col),
      }),
    );
    const nodes: Node[] = [view.empty ? h('div', { class: 'state empty', part: 'state empty' }, 'No more rows') : table];
    if (view.hasPrev || view.hasMore) nodes.push(this.renderPager(view));
    if (view.truncated) nodes.push(h('div', { class: 'notice', role: 'note' }, 'Results were truncated at the server row limit.'));
    this.show(...nodes);
  }

  /**
   * For the chat: the first `pages` pages of rows (same filters and sort as on screen), not only the
   * visible page. Falls back to the visible snapshot while nothing is shown or if fetching fails.
   */
  override async chatData(pages: number, signal?: AbortSignal): Promise<ChatData | null> {
    const visible = this.snapshot();
    if (!visible || !this.lastView || !visible.rows.length) return visible ? { snapshot: visible } : null;
    const cfg = this.tableConfig();
    // The page and sort the visible rows belong to: paging during the fetch must not pair them with another page.
    const state = this.state;
    // Paged far past the row cap: send what is on screen rather than rows the user isn't looking at.
    if (visiblePageBeyondChatRows(state.page, cfg.pageSize)) return { snapshot: visible };
    const sort = state.sort ?? cfg.orderBy?.[0] ?? null;
    const client = this.getClientInstance();
    if (client !== this.#chatClient) {
      this.#chatClient = client;
      this.#chatRows.reset();
    }
    let got;
    try {
      got = await this.#chatRows.get((spec, o) => client.query(spec, o), cfg, state.sort, chatRowCount(pages, cfg.pageSize, state.page), signal);
    } catch (err) {
      signal?.throwIfAborted();
      if (isAbortError(err)) throw err;
      // Fall back to what is on screen now: the table may have paged or reloaded during the fetch.
      const now = this.snapshot();
      return now ? fallbackChatData(now) : null;
    }
    // The table paged, sorted or reloaded while fetching: the visible rows and page read above no
    // longer match the screen. Start again from what is shown now (nothing while it loads); after
    // paging, the rows just fetched are still cached.
    if (this.state !== state || this.snapshot() !== visible) return this.chatData(pages, signal);
    const labels = this.labels();
    const cells = tableCells({ columns: got.columns, rows: got.rows, formats: this.formats(), labels, hidden: this.hiddenColumns(cfg), ...this.formatOptions });
    return tableChatData({
      visibleRows: visible.rows,
      widget: this.localName,
      title: this.attr('heading'),
      columns: cells.columns,
      rows: cells.rows,
      total: got.total,
      hasMore: got.hasMore,
      ...(got.capped ? { capped: true } : {}),
      page: state.page,
      pageSize: cfg.pageSize ?? DEFAULT_PAGE_SIZE,
      sort,
      filters: cfg.filters,
      label: (col) => labels?.[col] ?? humanize(col),
    });
  }

  private renderPager(view: TableView): HTMLElement {
    const go = (page: number) => {
      this.state = { ...this.state, page };
      this.#navigating = true;
      void this.refresh();
    };
    return h(
      'nav',
      { class: 'pager', part: 'pager', 'aria-label': 'Pagination' },
      h('button', { type: 'button', class: 'btn', 'data-action': 'prev', disabled: !view.hasPrev, onclick: () => go(view.page - 1) }, '‹ Prev'),
      h('span', { 'data-page': view.page + 1 }, `Page ${view.page + 1}`),
      h('button', { type: 'button', class: 'btn', 'data-action': 'next', disabled: !view.hasMore, onclick: () => go(view.page + 1) }, 'Next ›'),
    );
  }
}
