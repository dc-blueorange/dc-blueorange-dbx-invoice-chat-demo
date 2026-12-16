import {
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
  type ColumnInfo,
  type Scalar,
  type TableConfig,
  type TableState,
  type TableView,
  type ValueFormat,
  tableCells,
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

  private renderPager(view: TableView): HTMLElement {
    const go = (page: number) => {
      this.state = { ...this.state, page };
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
