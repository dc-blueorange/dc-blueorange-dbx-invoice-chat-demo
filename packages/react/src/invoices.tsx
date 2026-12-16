import {
  DEFAULT_PAGE_SIZE,
  formatValue,
  invoiceColumns,
  invoiceDetailSpecs,
  invoiceDetailView,
  invoiceFormats,
  invoiceLabels,
  invoiceLineLabels,
  invoiceLineColumns,
  invoiceListTable,
  invoiceSnapshot,
  emptySnapshot,
  tableCells,
  statusToken,
  type Filter,
  type InvoiceColumns,
  type InvoiceLineColumns,
  type Scalar,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { useMemo } from 'react';
import { useDbxQuery, useDbxSnapshot } from './context.js';
import { DataTable } from './DataTable.js';
import { PagedTable } from './DbxTable.js';
import { Frame, StateMessage, type CommonProps } from './frame.js';

function StatusBadge({ value }: { value: Scalar }) {
  return <span className={`dbx-badge ${statusToken(value)}`}>{String(value).replace(/_/g, ' ')}</span>;
}

export interface DbxInvoiceListProps extends CommonProps {
  source?: string;
  status?: string;
  customer?: string;
  filters?: Filter[];
  pageSize?: number;
  /** Remap invoice column names, e.g. { balance: "open_amount" }. */
  columns?: Partial<InvoiceColumns>;
  /** Highlighted invoice id. */
  selectedId?: string | null;
  onSelect?: (invoiceId: Scalar, invoice: Record<string, Scalar>) => void;
}

/** Preset invoice table: status badges, currency/date formats, row selection. */
export function DbxInvoiceList({ source, status, customer, filters, pageSize, columns, selectedId, onSelect, ...common }: DbxInvoiceListProps) {
  const c = useMemo(() => invoiceColumns(columns), [JSON.stringify(columns)]); // eslint-disable-line react-hooks/exhaustive-deps
  const config = invoiceListTable({ source, columns: c, status, customer, filters, pageSize: pageSize ?? DEFAULT_PAGE_SIZE });
  return (
    <PagedTable
      {...common}
      config={config}
      formats={invoiceFormats(c)}
      labels={invoiceLabels(c)}
      hidden={c.id !== c.number ? new Set([c.id]) : undefined}
      wrap={new Set([c.customer])}
      emptyMessage="No invoices found"
      widget="dbx-invoice-list"
      renderCell={(col, value) => (col.name === c.status && value !== null ? <StatusBadge value={value} /> : undefined)}
      isSelected={selectedId == null ? undefined : (row, cols) => String(row[cols.findIndex((x) => x.name === c.id)]) === String(selectedId)}
      onRowClick={onSelect ? (row) => onSelect(row[c.id] ?? null, row) : undefined}
    />
  );
}

export interface DbxInvoiceDetailProps extends CommonProps {
  invoiceId?: string | number | null;
  source?: string;
  linesSource?: string;
  columns?: Partial<InvoiceColumns>;
  lineColumns?: Partial<InvoiceLineColumns>;
}

/** Invoice header + line items. Renders a prompt when no invoiceId is given and "not found" for unknown ids. */
export function DbxInvoiceDetail({ invoiceId, source, linesSource, columns, lineColumns, ...common }: DbxInvoiceDetailProps) {
  const c = useMemo(() => invoiceColumns(columns), [JSON.stringify(columns)]); // eslint-disable-line react-hooks/exhaustive-deps
  const l = useMemo(() => invoiceLineColumns(lineColumns), [JSON.stringify(lineColumns)]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = invoiceId === null || invoiceId === undefined ? undefined : String(invoiceId);
  const specs = invoiceDetailSpecs(id, { source, linesSource, columns: c, lineColumns: l });
  const header = useDbxQuery(specs?.header ?? null);
  const lines = useDbxQuery(specs?.lines ?? null);
  const fmtOpts = { locale: common.locale, currency: common.currency };
  const loading = header.loading || lines.loading;

  let body;
  let snapshot: WidgetSnapshot | null = null;
  if (!specs) {
    body = <StateMessage kind="empty">Select an invoice to see its details</StateMessage>;
    snapshot = emptySnapshot('dbx-invoice-detail', common.heading, 'Select an invoice to see its details');
  }
  else if (header.error || lines.error) body = <StateMessage kind="error">{(header.error ?? lines.error)!.message}</StateMessage>;
  else if (!header.data || !lines.data) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else {
    const view = invoiceDetailView(header.data, lines.data);
    if (!view.found) {
      body = <StateMessage kind="empty">Invoice {id} was not found</StateMessage>;
      snapshot = emptySnapshot('dbx-invoice-detail', common.heading, `Invoice ${id} was not found`);
    } else {
      const inv = view.invoice;
      const formats = invoiceFormats(c, l);
      const fmt = (col: string) => formatValue(inv[col] ?? null, formats[col] ?? 'auto', fmtOpts);
      const fields: [string, string][] = [
        ['Invoice date', c.date],
        ['Due date', c.due],
        ['Total', c.amount],
        ['Balance due', c.balance],
      ];
      const number = String(inv[c.number] ?? inv[c.id] ?? id);
      const status = inv[c.status];
      const lineCells = tableCells({ columns: view.lines.columns, rows: view.lines.rows, formats, labels: invoiceLineLabels(l), hidden: new Set([l.line]), ...fmtOpts });
      snapshot = invoiceSnapshot({
        title: common.heading ?? `Invoice ${number}`,
        fields: [
          ['Invoice', number],
          ...(status != null ? [['Status', String(status)] as [string, string]] : []),
          ...([['Customer', c.customer], ...fields] as [string, string][]).filter(([, col]) => col in inv).map(([label, col]) => [label, fmt(col)] as [string, string]),
        ],
        lineColumns: lineCells.columns,
        lines: lineCells.rows,
      });
      body = (
        <>
          <div className="dbx-inv-head">
            <span className="dbx-inv-number">{String(inv[c.number] ?? inv[c.id] ?? id)}</span>
            {inv[c.status] != null ? <StatusBadge value={inv[c.status]!} /> : null}
            <span className="dbx-inv-customer">{fmt(c.customer)}</span>
          </div>
          <dl className="dbx-inv-fields">
            {fields
              .filter(([, col]) => col in inv)
              .map(([label, col]) => (
                <div key={col}>
                  <dt>{label}</dt>
                  <dd data-field={col}>{fmt(col)}</dd>
                </div>
              ))}
          </dl>
          <div className="dbx-lines-title">Line items ({view.lines.rows.length})</div>
          {view.lines.rows.length ? (
            <DataTable
              columns={view.lines.columns}
              rows={view.lines.rows}
              formats={formats}
              labels={invoiceLineLabels(l)}
              hidden={new Set([l.line])}
              caption="Line items"
              className="dbx-lines"
              {...fmtOpts}
            />
          ) : (
            <div className="dbx-state dbx-empty">No line items</div>
          )}
        </>
      );
    }
  }
  // While a reload is in flight the previous data is still on screen, but `snapshot` may already pair it
  // with the new page, sort, filters or props: report nothing until the new data arrives.
  useDbxSnapshot(loading ? null : snapshot);
  return (
    <Frame {...common} busy={loading}>
      {body}
    </Frame>
  );
}
