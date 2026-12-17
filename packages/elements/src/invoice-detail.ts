import {
  formatValue,
  invoiceColumns,
  invoiceSnapshot,
  invoiceDetailSpecs,
  invoiceDetailView,
  invoiceFormats,
  invoiceLineColumns,
  invoiceLineLabels,
  statusToken,
  type InvoiceColumns,
  type InvoiceLineColumns,
  type QueryResult,
  type Scalar,
  type ValueFormat,
  tableCells,
} from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES, DbxElement } from './base.js';
import { h } from './dom.js';
import { parseColumnMap } from './invoice-list.js';
import { renderTable } from './render-table.js';

/**
 * `<dbx-invoice-detail invoice-id="INV-10001">` — invoice header + line items.
 * `for="my-list"` follows the selection of `<dbx-invoice-list id="my-list">` with no JavaScript.
 */
export class DbxInvoiceDetail extends DbxElement {
  static override styles = /* css */ `
    .head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
    .number { font-size: 18px; font-weight: 650; }
    .customer { color: var(--_muted); }
    dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px 16px; margin: 0 0 16px; }
    dt { color: var(--_muted); font-size: 12px; }
    dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
    .lines-title { font-size: 13px; font-weight: 600; margin: 0 0 8px; }
    .lines td:not(.num) { white-space: normal; }
  `;

  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'invoice-id', 'source', 'lines-source', 'column-map', 'line-column-map', 'for'];
  }

  private followed: { target: EventTarget; listener: EventListener } | undefined;

  override connectedCallback(): void {
    this.follow();
    super.connectedCallback();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unfollow();
  }

  protected override onAttributeChange(name: string): void {
    if (name === 'for' && this.isConnected) this.follow();
  }

  private unfollow(): void {
    if (this.followed) this.followed.target.removeEventListener('dbx-invoice-select', this.followed.listener);
    this.followed = undefined;
  }

  /** Listen at the document for selections from the element whose id matches `for`. */
  private follow(): void {
    this.unfollow();
    const id = this.attr('for');
    if (!id) return;
    const listener: EventListener = (event) => {
      const source = event.composedPath()[0] as Element | undefined;
      if (source?.id !== id) return;
      const invoiceId = (event as CustomEvent<{ invoiceId: Scalar }>).detail?.invoiceId;
      if (invoiceId !== null && invoiceId !== undefined) this.setAttribute('invoice-id', String(invoiceId));
    };
    document.addEventListener('dbx-invoice-select', listener);
    this.followed = { target: document, listener };
  }

  private columns(): InvoiceColumns {
    return invoiceColumns(parseColumnMap<InvoiceColumns>(this.attr('column-map'), 'column-map'));
  }

  private lineColumns(): InvoiceLineColumns {
    return invoiceLineColumns(parseColumnMap<InvoiceLineColumns>(this.attr('line-column-map'), 'line-column-map'));
  }

  protected async load(signal: AbortSignal): Promise<void> {
    const c = this.columns();
    const l = this.lineColumns();
    const id = this.attr('invoice-id');
    const specs = invoiceDetailSpecs(id, { source: this.attr('source'), linesSource: this.attr('lines-source'), columns: c, lineColumns: l });
    if (!specs) {
      this.renderState('empty', 'Select an invoice to see its details');
      return;
    }
    const [header, lines] = await Promise.all([this.query(specs.header, signal), this.query(specs.lines, signal)]);
    const view = invoiceDetailView(header, lines);
    if (!view.found) {
      this.renderState('empty', `Invoice ${id} was not found`);
      return;
    }
    const inv = view.invoice;
    const formats = invoiceFormats(c, l);
    const fmt = (col: string) => formatValue(inv[col] ?? null, formats[col] ?? 'auto', this.formatOptions);
    const field = (label: string, col: string) => (col in inv ? [h('div', {}, h('dt', {}, label), h('dd', { 'data-field': col }, fmt(col)))] : []);
    const status = inv[c.status];
    const fieldText: [string, string][] = [
      ['Invoice', String(inv[c.number] ?? inv[c.id] ?? id)],
      ...(status !== undefined && status !== null ? [['Status', String(status)] as [string, string]] : []),
      ...([['Customer', c.customer], ['Invoice date', c.date], ['Due date', c.due], ['Total', c.amount], ['Balance due', c.balance]] as const)
        .filter(([, col]) => col in inv)
        .map(([label, col]) => [label, fmt(col)] as [string, string]),
    ];
    const lineCells = tableCells({ columns: view.lines.columns, rows: view.lines.rows, formats, labels: invoiceLineLabels(l), hidden: new Set([l.line]), ...this.formatOptions });
    this.setSnapshot(invoiceSnapshot({ title: this.attr('heading') ?? `Invoice ${fieldText[0]![1]}`, fields: fieldText, lineColumns: lineCells.columns, lines: lineCells.rows }));

    this.show(
      h(
        'div',
        { class: 'head', part: 'invoice-head' },
        h('span', { class: 'number', 'data-field': c.number }, String(inv[c.number] ?? inv[c.id] ?? id)),
        status !== undefined && status !== null ? h('span', { class: `badge ${statusToken(status)}` }, String(status).replace(/_/g, ' ')) : null,
        h('span', { class: 'customer', 'data-field': c.customer }, fmt(c.customer)),
      ),
      h('dl', {}, ...field('Invoice date', c.date), ...field('Due date', c.due), ...field('Total', c.amount), ...field('Balance due', c.balance)),
      h('div', { class: 'lines-title' }, `Line items (${view.lines.rows.length})`),
      this.renderLines(view.lines, formats, l),
    );
  }

  private renderLines(lines: QueryResult, formats: Record<string, ValueFormat>, l: InvoiceLineColumns): Node {
    if (!lines.rows.length) return h('div', { class: 'state empty' }, 'No line items');
    const table = renderTable({
      columns: lines.columns,
      rows: lines.rows,
      formats,
      labels: invoiceLineLabels(l),
      // The line id only orders the lines; real ids are large global numbers, so it is not shown.
      hidden: new Set([l.line]),
      ...this.formatOptions,
      caption: 'Line items',
    });
    table.classList.add('lines');
    return table;
  }
}
