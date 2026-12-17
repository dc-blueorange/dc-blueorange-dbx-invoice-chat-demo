import { columnFormat, formatValue, humanize, isNumericType, type ColumnInfo, type OrderBy, type Scalar, type ValueFormat } from '@dbx-widgets/core';
import type { ReactNode, Ref } from 'react';

export interface DataTableProps {
  columns: ColumnInfo[];
  rows: Scalar[][];
  formats?: Record<string, ValueFormat>;
  labels?: Record<string, string>;
  hidden?: Set<string>;
  /** Text columns allowed to wrap instead of widening the table. */
  wrap?: Set<string>;
  locale?: string;
  currency?: string;
  sort?: OrderBy | null;
  onSort?: (column: string) => void;
  onRowClick?: (row: Record<string, Scalar>, index: number) => void;
  selectedIndex?: number;
  renderCell?: (column: ColumnInfo, value: Scalar) => ReactNode | undefined;
  caption?: string;
  className?: string;
  /** The scroll area (a list watches it to load more as it scrolls). */
  scrollRef?: Ref<HTMLDivElement>;
  /** Rendered inside the scroll area after the table (a list's load-more sentinel). */
  after?: ReactNode;
}

/** Presentational table; React escapes all text content. */
export function DataTable(p: DataTableProps) {
  const visible = p.columns.map((c, i) => ({ c, i })).filter(({ c }) => !p.hidden?.has(c.name));
  const fmtOpts = { locale: p.locale, currency: p.currency };
  return (
    <div ref={p.scrollRef} className={`dbx-scroll${p.className ? ` ${p.className}` : ''}`}>
      <table>
        {p.caption ? <caption className="dbx-sr-only">{p.caption}</caption> : null}
        <thead>
          <tr>
            {visible.map(({ c }) => {
              const label = p.labels?.[c.name] ?? humanize(c.name);
              const sorted = p.sort?.column === c.name ? (p.sort.dir === 'desc' ? 'descending' : 'ascending') : p.onSort ? 'none' : undefined;
              return (
                <th key={c.name} scope="col" className={isNumericType(c.type) && columnFormat(c, p.formats) !== 'text' ? 'dbx-num' : undefined} aria-sort={sorted}>
                  {p.onSort ? (
                    <button type="button" data-column={c.name} onClick={() => p.onSort!(c.name)}>
                      {label}
                      <span className="dbx-arrow" aria-hidden="true" />
                    </button>
                  ) : (
                    label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((row, ri) => {
            const obj = p.onRowClick ? Object.fromEntries(p.columns.map((c, i) => [c.name, row[i] ?? null])) : undefined;
            const activate = () => p.onRowClick?.(obj!, ri);
            return (
              <tr
                key={ri}
                tabIndex={p.onRowClick ? 0 : undefined}
                aria-selected={p.onRowClick && p.selectedIndex === ri ? true : undefined}
                onClick={p.onRowClick ? activate : undefined}
                onKeyDown={
                  p.onRowClick
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          activate();
                        }
                      }
                    : undefined
                }
              >
                {visible.map(({ c, i }) => {
                  const value = row[i] ?? null;
                  const fmt = columnFormat(c, p.formats);
                  const custom = p.renderCell?.(c, value);
                  return (
                    <td key={c.name} className={isNumericType(c.type) && fmt !== 'text' ? 'dbx-num' : p.wrap?.has(c.name) ? 'dbx-wrap' : undefined}>
                      {custom ?? formatValue(value, fmt, fmtOpts)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {p.after}
    </div>
  );
}
