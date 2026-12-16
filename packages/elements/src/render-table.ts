import { columnFormat, formatValue, humanize, isNumericType, type ColumnInfo, type OrderBy, type Scalar, type ValueFormat } from '@dbx-widgets/core';
import { h } from './dom.js';

export interface RenderTableOptions {
  columns: ColumnInfo[];
  rows: Scalar[][];
  formats?: Record<string, ValueFormat>;
  labels?: Record<string, string>;
  hidden?: Set<string>;
  /** Text columns allowed to wrap (e.g. long customer names) instead of widening the table. */
  wrap?: Set<string>;
  locale?: string;
  currency?: string;
  sort?: OrderBy | null;
  onSort?: (column: string) => void;
  onRowClick?: (row: Record<string, Scalar>, index: number) => void;
  selectedIndex?: number;
  renderCell?: (column: ColumnInfo, value: Scalar) => Node | null;
  caption?: string;
}

/** Render a scrollable HTML table. Pure DOM; all values go through textContent. */
export function renderTable(o: RenderTableOptions): HTMLDivElement {
  const visible = o.columns.map((c, i) => ({ c, i })).filter(({ c }) => !o.hidden?.has(c.name));
  const fmtOpts = { locale: o.locale, currency: o.currency };

  const headRow = h('tr');
  for (const { c } of visible) {
    const label = o.labels?.[c.name] ?? humanize(c.name);
    const sorted = o.sort?.column === c.name ? (o.sort.dir === 'desc' ? 'descending' : 'ascending') : null;
    const th = h('th', { scope: 'col', class: isNumericType(c.type) && columnFormat(c, o.formats) !== 'text' ? 'num' : null, 'aria-sort': sorted ?? (o.onSort ? 'none' : null) });
    if (o.onSort) {
      th.append(h('button', { type: 'button', 'data-column': c.name, onclick: () => o.onSort!(c.name) }, label, h('span', { class: 'arrow', 'aria-hidden': 'true' })));
    } else {
      th.textContent = label;
    }
    headRow.append(th);
  }

  const body = h('tbody');
  o.rows.forEach((row, ri) => {
    const tr = h('tr', { part: 'row' });
    if (o.onRowClick) {
      const obj = Object.fromEntries(o.columns.map((c, i) => [c.name, row[i] ?? null]));
      tr.tabIndex = 0;
      if (o.selectedIndex === ri) tr.setAttribute('aria-selected', 'true');
      tr.addEventListener('click', () => o.onRowClick!(obj, ri));
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          o.onRowClick!(obj, ri);
        }
      });
    }
    for (const { c, i } of visible) {
      const value = row[i] ?? null;
      const custom = o.renderCell?.(c, value);
      const fmt = columnFormat(c, o.formats);
      const numeric = isNumericType(c.type) && fmt !== 'text';
      tr.append(h('td', { class: numeric ? 'num' : o.wrap?.has(c.name) ? 'wrap' : null }, custom ?? formatValue(value, fmt, fmtOpts)));
    }
    body.append(tr);
  });

  const table = h('table', { part: 'table' }, o.caption ? h('caption', { class: 'sr-only' }, o.caption) : null, h('thead', {}, headRow), body);
  return h('div', { class: 'scroll' }, table);
}

/**
 * The table's visible columns and cells as text, exactly as renderTable displays them
 * (same hidden columns, labels and formats). Used for chat snapshots.
 */
export function tableCells(o: Pick<RenderTableOptions, 'columns' | 'rows' | 'formats' | 'labels' | 'hidden' | 'locale' | 'currency'>): { columns: string[]; rows: string[][] } {
  const visible = o.columns.map((c, i) => ({ c, i })).filter(({ c }) => !o.hidden?.has(c.name));
  const fmtOpts = { locale: o.locale, currency: o.currency };
  return {
    columns: visible.map(({ c }) => o.labels?.[c.name] ?? humanize(c.name)),
    rows: o.rows.map((row) => visible.map(({ c, i }) => formatValue(row[i] ?? null, columnFormat(c, o.formats), fmtOpts))),
  };
}
