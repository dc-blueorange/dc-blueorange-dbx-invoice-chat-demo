import {
  DEFAULT_PAGE_SIZE,
  invoiceColumns,
  invoiceFormats,
  invoiceLabels,
  invoiceListTable,
  parseFilters,
  parseIntAttr,
  statusToken,
  type ColumnInfo,
  type InvoiceColumns,
  type Scalar,
  type TableConfig,
  type TableView,
  type ValueFormat,
} from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES } from './base.js';
import { h } from './dom.js';
import { DbxTable } from './table.js';

export function parseColumnMap<T extends object>(attr: string | undefined, name: string): Partial<T> | undefined {
  if (!attr) return undefined;
  try {
    const v = JSON.parse(attr) as unknown;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error();
    return v as Partial<T>;
  } catch {
    throw new Error(`${name} attribute must be a JSON object`);
  }
}

/**
 * `<dbx-invoice-list status="Overdue" page-size="10">` — preset table over the `invoices` source.
 * Click a row to emit `dbx-invoice-select` with `{ invoiceId, invoice }`.
 * Column names can be remapped: `column-map='{"balance":"open_amount"}'`.
 */
export class DbxInvoiceList extends DbxTable {
  static override get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'status', 'customer', 'filters', 'page-size', 'column-map', 'selected'];
  }

  protected columns(): InvoiceColumns {
    return invoiceColumns(parseColumnMap<InvoiceColumns>(this.attr('column-map'), 'column-map'));
  }

  protected override tableConfig(): TableConfig {
    return invoiceListTable({
      source: this.attr('source'),
      columns: this.columns(),
      status: this.attr('status'),
      customer: this.attr('customer'),
      filters: parseFilters(this.attr('filters')),
      pageSize: parseIntAttr(this.attr('page-size'), DEFAULT_PAGE_SIZE, 1, 500),
    });
  }

  protected override formats(): Record<string, ValueFormat> {
    return invoiceFormats(this.columns());
  }

  protected override labels(): Record<string, string> {
    return invoiceLabels(this.columns());
  }

  protected override wrapColumns(): Set<string> {
    return new Set([this.columns().customer]);
  }

  protected override hiddenColumns(): Set<string> {
    const c = this.columns();
    // The id is fetched for selection; hide it when a separate invoice number is shown.
    return c.id !== c.number ? new Set([c.id]) : new Set();
  }

  protected override renderCell(column: ColumnInfo, value: Scalar): Node | null {
    if (column.name !== this.columns().status || value === null) return null;
    return h('span', { class: `badge ${statusToken(value)}` }, String(value).replace(/_/g, ' '));
  }

  protected override selectedIndex(view: TableView): number | undefined {
    const selected = this.attr('selected');
    if (!selected) return undefined;
    const idx = view.columns.findIndex((c) => c.name === this.columns().id);
    const i = view.rows.findIndex((r) => String(r[idx]) === selected);
    return i < 0 ? undefined : i;
  }

  protected override onRowClick(row: Record<string, Scalar>, index: number): void {
    super.onRowClick(row, index);
    const invoiceId = row[this.columns().id];
    this.dispatchEvent(new CustomEvent('dbx-invoice-select', { detail: { invoiceId, invoice: row }, bubbles: true, composed: true }));
    if (invoiceId !== null && invoiceId !== undefined) this.setAttribute('selected', String(invoiceId));
  }

  protected override onAttributeChange(name: string): void {
    if (name === 'selected') this.updateSelection();
    else super.onAttributeChange(name);
  }

  protected override reloadsOn(name: string): boolean {
    return name !== 'selected';
  }

  /** Re-highlight the selected row in place, without re-querying. */
  private updateSelection(): void {
    if (!this.lastView) return;
    const selected = this.selectedIndex(this.lastView);
    this.content.querySelectorAll('tbody tr').forEach((tr, i) => {
      if (i === selected) tr.setAttribute('aria-selected', 'true');
      else tr.removeAttribute('aria-selected');
    });
  }

  protected override emptyMessage(): string {
    return 'No invoices found';
  }
}
