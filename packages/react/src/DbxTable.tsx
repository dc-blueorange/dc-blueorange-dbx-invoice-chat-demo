import {
  DEFAULT_PAGE_SIZE,
  INITIAL_TABLE_STATE,
  nextSort,
  parseOrderBy,
  emptySnapshot,
  humanize,
  tableCells,
  tableSnapshot,
  tableSpec,
  tableView,
  type ColumnInfo,
  type Filter,
  type OrderBy,
  type Scalar,
  type TableConfig,
  type TableState,
  type ValueFormat,
  type WidgetSnapshot,
} from '@dbx-widgets/core';
import { useState, type ReactNode } from 'react';
import { useDbxQuery, useDbxSnapshot } from './context.js';
import { DataTable } from './DataTable.js';
import { Frame, StateMessage, useSpec, type CommonProps } from './frame.js';

export interface DbxTableProps extends CommonProps {
  source: string;
  columns?: string[];
  filters?: Filter[];
  /** Default sort: "col desc, other" or OrderBy[]. */
  orderBy?: string | OrderBy[];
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

/** Shared paged/sortable table used by DbxTable and DbxInvoiceList. */
export function PagedTable({ config, formats, labels, hidden, wrap, emptyMessage = 'No data', onRowClick, isSelected, renderCell, configError, widget = 'dbx-table', ...common }: TableBodyProps) {
  // Paging/sorting state is tied to the configuration: a new config starts again from page 1, unsorted.
  const configKey = JSON.stringify(config);
  const [stored, setStored] = useState<{ key: string; state: TableState }>({ key: configKey, state: INITIAL_TABLE_STATE });
  const state = stored.key === configKey ? stored.state : INITIAL_TABLE_STATE;
  const setState = (update: (s: TableState) => TableState) =>
    setStored((prev) => ({ key: configKey, state: update(prev.key === configKey ? prev.state : INITIAL_TABLE_STATE) }));

  const { data, error, loading } = useDbxQuery(configError ? null : tableSpec(config, state));

  let body: ReactNode;
  let snapshot: WidgetSnapshot | null = null;
  if (configError) body = <StateMessage kind="error">{configError.message}</StateMessage>;
  else if (error) body = <StateMessage kind="error">{error.message}</StateMessage>;
  else if (!data) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else {
    const view = tableView(data, config, state);
    if (view.empty && !view.hasPrev) {
      body = <StateMessage kind="empty">{emptyMessage}</StateMessage>;
      snapshot = emptySnapshot(widget, common.heading, emptyMessage);
    } else {
      const cells = tableCells({ columns: view.columns, rows: view.rows, formats, labels, hidden, locale: common.locale, currency: common.currency });
      snapshot = tableSnapshot({
        widget,
        title: common.heading,
        columns: cells.columns,
        rows: cells.rows,
        page: view.page,
        pageSize: config.pageSize ?? DEFAULT_PAGE_SIZE,
        hasMore: view.hasMore,
        sort: state.sort ?? config.orderBy?.[0] ?? null,
        filters: config.filters,
        label: (col) => labels?.[col] ?? humanize(col),
      });
      const selectedIndex = isSelected ? view.rows.findIndex((r) => isSelected(r, view.columns)) : -1;
      body = (
        <>
          {view.empty ? (
            <StateMessage kind="empty">No more rows</StateMessage>
          ) : (
            <DataTable
              columns={view.columns}
              rows={view.rows}
              formats={formats}
              labels={labels}
              hidden={hidden}
              wrap={wrap}
              locale={common.locale}
              currency={common.currency}
              sort={state.sort ?? config.orderBy?.[0] ?? null}
              onSort={(column) => setState((s) => ({ sort: nextSort(s.sort, column), page: 0 }))}
              onRowClick={onRowClick ? (row) => onRowClick(row) : undefined}
              selectedIndex={selectedIndex < 0 ? undefined : selectedIndex}
              renderCell={renderCell}
              caption={common.heading ?? config.source}
            />
          )}
          {view.hasPrev || view.hasMore ? (
            <nav className="dbx-pager" aria-label="Pagination">
              <button type="button" className="dbx-btn" data-action="prev" disabled={!view.hasPrev || loading} onClick={() => setState((s) => ({ ...s, page: s.page - 1 }))}>
                ‹ Prev
              </button>
              <span>Page {view.page + 1}</span>
              <button type="button" className="dbx-btn" data-action="next" disabled={!view.hasMore || loading} onClick={() => setState((s) => ({ ...s, page: s.page + 1 }))}>
                Next ›
              </button>
            </nav>
          ) : null}
          {view.truncated ? (
            <div className="dbx-notice" role="note">
              Results were truncated at the server row limit.
            </div>
          ) : null}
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

/** Sortable, paginated table over a source. */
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
    <PagedTable
      {...common}
      config={config ?? { source }}
      configError={error}
      formats={formats}
      labels={labels}
      onRowClick={onRowClick}
    />
  );
}
