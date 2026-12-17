/**
 * Renderer-agnostic view models shared by the Web Components and React packages:
 * attribute parsing, QuerySpec builders, and result → view transforms.
 */
import { isTemporalType } from './coerce.js';
import { QueryValidationError } from './errors.js';
import { formatCompact, isFormat, type ValueFormat } from './format.js';
import { bandScale, linearScale, niceTicks } from './scale.js';
import { AGG_FNS, type AggFn, type ColumnInfo, type Filter, type OrderBy, type QueryResult, type QuerySpec, type Scalar } from './types.js';
import { validateQuerySpec } from './validate.js';

// ---------------------------------------------------------------- attribute parsing

/** "a, b ,c" → ["a","b","c"]; empty/absent → undefined. */
export function parseList(attr: string | null | undefined): string[] | undefined {
  if (!attr) return undefined;
  const items = attr.split(',').map((s) => s.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

/** JSON array of filters, e.g. '[{"column":"status","op":"=","value":"Overdue"}]'. */
export function parseFilters(attr: string | null | undefined): Filter[] | undefined {
  if (!attr || !attr.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(attr);
  } catch {
    throw new QueryValidationError('filters attribute is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new QueryValidationError('filters attribute must be a JSON array');
  // Validate shape early using the same rules as the server.
  return validateQuerySpec({ source: 'x', filters: parsed }).filters;
}

/** "due_date desc, customer_name" → [{column:"due_date",dir:"desc"},{column:"customer_name",dir:"asc"}]. */
export function parseOrderBy(attr: string | null | undefined): OrderBy[] | undefined {
  const parts = parseList(attr);
  if (!parts) return undefined;
  return parts.map((part) => {
    const [column = '', dirRaw] = part.split(/\s+/);
    const dir = (dirRaw ?? 'asc').toLowerCase();
    if (dir !== 'asc' && dir !== 'desc') throw new QueryValidationError(`order-by: invalid direction '${dirRaw}'`);
    return { column, dir };
  });
}

/** "amount:currency, due_date:date" → { amount: "currency", due_date: "date" }. */
export function parseFormats(attr: string | null | undefined): Record<string, ValueFormat> | undefined {
  const parts = parseList(attr);
  if (!parts) return undefined;
  const out: Record<string, ValueFormat> = {};
  for (const part of parts) {
    const [col, fmt] = part.split(':').map((s) => s.trim());
    if (!col || !isFormat(fmt)) throw new QueryValidationError(`formats: invalid entry '${part}'`);
    out[col] = fmt;
  }
  return out;
}

export function parseIntAttr(attr: string | null | undefined, fallback: number, min: number, max: number): number {
  if (attr === null || attr === undefined || attr.trim() === '') return fallback;
  const n = Number(attr);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function parseAgg(attr: string | null | undefined): AggFn | undefined {
  if (!attr) return undefined;
  const v = attr.trim().toLowerCase();
  if (!(AGG_FNS as readonly string[]).includes(v)) throw new QueryValidationError(`agg must be one of ${AGG_FNS.join(', ')}`);
  return v as AggFn;
}

// ---------------------------------------------------------------- generic helpers

export function rowsToObjects(result: Pick<QueryResult, 'columns' | 'rows'>): Record<string, Scalar>[] {
  return result.rows.map((row) => Object.fromEntries(result.columns.map((c, i) => [c.name, row[i] ?? null])));
}

/** Pick a display format for a column: explicit override → DATE/TIMESTAMP → auto. */
export function columnFormat(column: ColumnInfo, overrides?: Record<string, ValueFormat>): ValueFormat {
  return overrides?.[column.name] ?? (isTemporalType(column.type) ? 'date' : 'auto');
}

// ---------------------------------------------------------------- table

export interface TableConfig {
  source: string;
  columns?: string[];
  filters?: Filter[];
  /** Default sort when the user has not clicked a header. */
  orderBy?: OrderBy[];
  /** Rows loaded per batch as the list scrolls (the `page-size` attribute / `pageSize` prop). */
  pageSize?: number;
}

/** Sort chosen by clicking a header (null: the configured default). */
export interface TableState {
  sort: OrderBy | null;
}

/** Rows per batch when none is configured. */
export const DEFAULT_PAGE_SIZE = 50;
/** A list stops loading more at this many rows (no virtualization: keeps the DOM bounded). */
export const MAX_LIST_ROWS = 5_000;
export const INITIAL_TABLE_STATE: TableState = { sort: null };

/** Rows per batch for a config. */
export function batchSize(cfg: TableConfig): number {
  return cfg.pageSize ?? DEFAULT_PAGE_SIZE;
}

/** The sort the list is shown in: the clicked header, else the configured default. */
export function effectiveSort(cfg: TableConfig, state: TableState): OrderBy | null {
  return state.sort ?? cfg.orderBy?.[0] ?? null;
}

/** The table's query without LIMIT/OFFSET: source, columns, filters and sort. */
export function tableSpec(cfg: TableConfig, state: TableState): QuerySpec {
  const spec: QuerySpec = { source: cfg.source };
  if (cfg.columns?.length) spec.select = cfg.columns;
  if (cfg.filters?.length) spec.filters = cfg.filters;
  const orderBy = state.sort ? [state.sort] : cfg.orderBy;
  if (orderBy?.length) spec.orderBy = orderBy;
  return spec;
}

/** Rows to ask for when the list has `loaded` rows and wants the next batch. */
export function nextListCount(cfg: TableConfig, loaded: number): number {
  return Math.min(MAX_LIST_ROWS, loaded + batchSize(cfg));
}

/** What an infinite-scrolling list shows. */
export interface TableView {
  columns: ColumnInfo[];
  /** Rows loaded so far, from the top. */
  rows: Scalar[][];
  /** Rows matching the filters, when known. */
  total: number | null;
  /** Scrolling further can load more rows. */
  hasMore: boolean;
  /** The server's row limit stopped loading (more rows exist but can't be fetched this way). */
  capped: boolean;
  /** The list reached MAX_LIST_ROWS with more rows left. */
  limited: boolean;
}

/** A list view from the rows fetched so far (`TableRows` from `TableRowCache`). */
export function tableView(got: { columns: ColumnInfo[]; rows: Scalar[][]; total: number | null; hasMore: boolean; capped?: boolean }): TableView {
  const limited = got.hasMore && got.rows.length >= MAX_LIST_ROWS;
  const capped = !!got.capped;
  return { columns: got.columns, rows: got.rows, total: got.total, hasMore: got.hasMore && !limited && !capped, capped, limited };
}

/** The footer under a list: how many rows are shown, and why loading stopped if it did. */
export function listStatus(view: TableView, loading: boolean): string {
  const n = view.rows.length;
  const fmt = (x: number) => x.toLocaleString('en-US');
  const of = view.total !== null && (view.hasMore || view.capped || view.limited) ? ` of ${fmt(view.total)}` : '';
  let text = `Showing ${fmt(n)}${of} row${n === 1 && !of ? '' : 's'}`;
  if (loading) text += ' · Loading…';
  else if (view.limited) text += `. The list stops at ${fmt(MAX_LIST_ROWS)} rows; filter or sort to see others.`;
  else if (view.capped) text += '. The server row limit stopped the list; filter or sort to see others.';
  return text;
}

/** Header click cycle: unsorted → asc → desc → unsorted. */
export function nextSort(current: OrderBy | null, column: string): OrderBy | null {
  if (!current || current.column !== column) return { column, dir: 'asc' };
  if (current.dir !== 'desc') return { column, dir: 'desc' };
  return null;
}

// ---------------------------------------------------------------- KPI

export interface KpiConfig {
  source: string;
  agg: AggFn;
  column?: string;
  filters?: Filter[];
}

export const KPI_ALIAS = 'dbx_value';

export function kpiSpec(cfg: KpiConfig): QuerySpec {
  const spec: QuerySpec = {
    source: cfg.source,
    aggregates: [{ fn: cfg.agg, ...(cfg.column ? { column: cfg.column } : {}), as: KPI_ALIAS }],
  };
  if (cfg.filters?.length) spec.filters = cfg.filters;
  return spec;
}

/** The aggregate value, or null when there are no rows or the aggregate is NULL (e.g. SUM over zero rows). */
export function kpiValue(result: QueryResult): number | null {
  const idx = result.columns.findIndex((c) => c.name === KPI_ALIAS);
  const v = result.rows[0]?.[idx < 0 ? 0 : idx];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

// ---------------------------------------------------------------- chart

export type ChartType = 'bar' | 'line';

export interface ChartConfig {
  source: string;
  type: ChartType;
  x: string;
  y?: string;
  agg?: AggFn;
  filters?: Filter[];
  orderBy?: OrderBy[];
  limit?: number;
}

export const CHART_ALIAS = 'dbx_value';
export const DEFAULT_CHART_LIMIT = 50;
export const MAX_CHART_LIMIT = 500;

/**
 * Line charts with no explicit orderBy fetch the *latest* N x values (x desc)
 * and chartPoints reverses them, so a limit keeps the most recent periods.
 */
function latestFirst(cfg: ChartConfig): boolean {
  return cfg.type === 'line' && !cfg.orderBy?.length;
}

/** Points a chart shows: its `limit`, clamped to 1–500 (default 50). */
export function chartLimit(cfg: ChartConfig): number {
  const raw = cfg.limit ?? DEFAULT_CHART_LIMIT;
  return Number.isFinite(raw) ? Math.min(MAX_CHART_LIMIT, Math.max(1, Math.trunc(raw))) : DEFAULT_CHART_LIMIT;
}

/**
 * For the chat: when the chart's query returned more rows than it shows (`rows` is the result's row
 * count; the query asks for one beyond the limit), other categories exist that it doesn't show. A
 * chart with exactly `limit` categories shows them all. Each point is still computed over all matching rows.
 */
export function chartLimitNote(cfg: ChartConfig, rows: number): string | undefined {
  const limit = chartLimit(cfg);
  if (rows <= limit) return undefined;
  if (latestFirst(cfg)) return `Shows only the latest ${limit} ${cfg.x} values; earlier ones are not shown.`;
  if (cfg.agg && !cfg.orderBy?.length) return `Shows only the top ${limit} by value; other categories are not shown, so the points do not add up to the overall total.`;
  return `Shows only the first ${limit} points; others are not shown.`;
}

/** The chart's query. It asks for one row beyond the limit, to tell whether more exist; chartPoints drops it. */
export function chartSpec(cfg: ChartConfig): QuerySpec {
  const limit = chartLimit(cfg) + 1;
  const filters = cfg.filters?.length ? { filters: cfg.filters } : {};
  if (cfg.agg) {
    if (cfg.agg !== 'count' && !cfg.y) throw new QueryValidationError(`chart: agg '${cfg.agg}' requires y`);
    // Let callers sort by the y column name; it is the aggregate alias in the generated query.
    const defaultOrder = latestFirst(cfg) ? [{ column: cfg.x, dir: 'desc' as const }] : [{ column: CHART_ALIAS, dir: 'desc' as const }];
    const orderBy = (cfg.orderBy?.length ? cfg.orderBy : defaultOrder).map(
      (o) => (o.column === cfg.y && o.column !== cfg.x ? { ...o, column: CHART_ALIAS } : o),
    );
    return {
      source: cfg.source,
      select: [cfg.x],
      groupBy: [cfg.x],
      aggregates: [{ fn: cfg.agg, ...(cfg.y ? { column: cfg.y } : {}), as: CHART_ALIAS }],
      ...filters,
      orderBy,
      limit,
    };
  }
  if (!cfg.y) throw new QueryValidationError('chart: y is required when agg is not set');
  const orderBy = cfg.orderBy?.length ? cfg.orderBy : latestFirst(cfg) ? [{ column: cfg.x, dir: 'desc' as const }] : undefined;
  return { source: cfg.source, select: [cfg.x, cfg.y], ...filters, ...(orderBy ? { orderBy } : {}), limit };
}

export interface ChartPoint {
  label: string;
  value: number | null;
}

const DATE_PART = /^(\d{4})-(\d{2})-(\d{2})/;

/** Calendar date of a DATE ("2025-01-31") or TIMESTAMP ("2025-01-01T00:00:00.000Z") value, read in UTC. */
function utcDate(value: Scalar): Date | null {
  if (typeof value === 'string') {
    const m = DATE_PART.exec(value);
    if (m && value.length === 10) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  // A timestamp without an offset (TIMESTAMP_NTZ) is wall-clock time: read it as UTC, not browser-local.
  const text = typeof value === 'string' && DATE_PART.test(value) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Labels for a date/timestamp x axis: "Jan 2025" when every value is the first of a month
 * (monthly series such as v_monthly_sales.month), otherwise "Jan 9, 2025". Formatted in UTC so
 * midnight-UTC timestamps never shift to the previous day or month in western time zones.
 */
function temporalLabels(values: Scalar[], locale?: string): string[] | null {
  const dates = values.map(utcDate);
  if (dates.some((d) => d === null)) return null;
  const monthly = (dates as Date[]).every((d) => d.getUTCDate() === 1 && d.getUTCHours() === 0 && d.getUTCMinutes() === 0);
  const fmt = new Intl.DateTimeFormat(locale, monthly ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { dateStyle: 'medium', timeZone: 'UTC' });
  return (dates as Date[]).map((d) => fmt.format(d));
}

export function chartPoints(result: QueryResult, cfg: ChartConfig, opts: { locale?: string } = {}): ChartPoint[] {
  const xi = result.columns.findIndex((c) => c.name === cfg.x);
  const yName = cfg.agg ? CHART_ALIAS : cfg.y;
  const yi = result.columns.findIndex((c) => c.name === yName);
  // The query fetched one row beyond the limit (to detect more): it isn't shown.
  const shown = result.rows.slice(0, chartLimit(cfg));
  const rows = latestFirst(cfg) ? shown.reverse() : shown;
  const xs = rows.map((row) => (xi < 0 ? null : (row[xi] ?? null)));
  const dated = xi >= 0 && isTemporalType(result.columns[xi]!.type) ? temporalLabels(xs, opts.locale) : null;
  return rows.map((row, i) => {
    const raw = yi < 0 ? null : row[yi];
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    const label = dated ? dated[i]! : xs[i] === null || xs[i] === undefined ? '(null)' : String(xs[i]);
    return { label, value: Number.isFinite(n) ? n : null };
  });
}

export interface ChartGeometryOptions {
  type: ChartType;
  width: number;
  height: number;
  margin?: { top: number; right: number; bottom: number; left: number };
  /** Format y-axis ticks as currency. */
  currency?: string | false;
  locale?: string;
}

export interface ChartGeometry {
  width: number;
  height: number;
  plot: { left: number; top: number; right: number; bottom: number };
  zeroY: number;
  yTicks: { y: number; label: string }[];
  xLabels: { x: number; label: string; full: string }[];
  bars: { x: number; y: number; width: number; height: number; point: ChartPoint }[];
  linePath: string;
  dots: { x: number; y: number; point: ChartPoint }[];
}

const DEFAULT_MARGIN = { top: 12, right: 12, bottom: 36, left: 56 };

function truncateLabel(s: string, max = 14): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Pure layout math for a bar/line chart; renderers just draw the returned shapes. */
export function chartGeometry(points: ChartPoint[], opts: ChartGeometryOptions): ChartGeometry {
  const m = opts.margin ?? DEFAULT_MARGIN;
  const plot = { left: m.left, top: m.top, right: opts.width - m.right, bottom: opts.height - m.bottom };
  const values = points.map((p) => p.value).filter((v): v is number => v !== null);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values), 5);
  const y = linearScale([ticks[0] ?? 0, ticks[ticks.length - 1] ?? 1], [plot.bottom, plot.top]);
  const zeroY = y(0);
  const tickFmt = (v: number) =>
    formatCompact(v, { locale: opts.locale, ...(opts.currency ? { asCurrency: true, currency: opts.currency } : {}) });
  const yTicks = ticks.map((t) => ({ y: y(t), label: tickFmt(t) }));

  const band = bandScale(points.length, [plot.left, plot.right], opts.type === 'bar' ? 0.25 : 0);
  const centerX = (i: number) => band(i) + band.bandwidth / 2;

  const maxLabels = Math.max(1, Math.floor((plot.right - plot.left) / 64));
  const every = Math.max(1, Math.ceil(points.length / maxLabels));
  // Fit each label in the space between shown labels (about 7px per character at 11px, which
  // covers wide fonts such as Lexend), so neighbours never run into each other.
  const room = ((plot.right - plot.left) / Math.max(1, points.length)) * every;
  const maxChars = Math.max(3, Math.min(14, Math.floor((room - 6) / 7)));
  const xLabels = points
    .map((p, i) => ({ x: centerX(i), label: truncateLabel(p.label, maxChars), full: p.label, i }))
    .filter(({ i }) => i % every === 0)
    .map(({ x, label, full }) => ({ x, label, full }));

  const bars =
    opts.type === 'bar'
      ? points.map((point, i) => {
          const vy = point.value === null ? zeroY : y(point.value);
          return { x: band(i), y: Math.min(vy, zeroY), width: band.bandwidth, height: Math.abs(zeroY - vy), point };
        })
      : [];

  const dots: ChartGeometry['dots'] = [];
  let linePath = '';
  if (opts.type === 'line') {
    let penDown = false;
    points.forEach((point, i) => {
      if (point.value === null) {
        penDown = false;
        return;
      }
      const px = centerX(i);
      const py = y(point.value);
      linePath += `${penDown ? 'L' : 'M'}${px.toFixed(2)},${py.toFixed(2)}`;
      penDown = true;
      dots.push({ x: px, y: py, point });
    });
  }

  return { width: opts.width, height: opts.height, plot, zeroY, yTicks, xLabels, bars, linePath, dots };
}

// ---------------------------------------------------------------- invoices

export interface InvoiceColumns {
  id: string;
  number: string;
  customer: string;
  date: string;
  due: string;
  amount: string;
  balance: string;
  status: string;
}

export interface InvoiceLineColumns {
  invoiceId: string;
  line: string;
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
}

export const DEFAULT_INVOICE_COLUMNS: InvoiceColumns = {
  id: 'invoice_id',
  number: 'invoice_number',
  customer: 'customer_name',
  date: 'invoice_date',
  due: 'due_date',
  amount: 'total_amount',
  balance: 'balance_due',
  status: 'status',
};

export const DEFAULT_LINE_COLUMNS: InvoiceLineColumns = {
  invoiceId: 'invoice_id',
  line: 'invoice_line_id',
  description: 'description',
  quantity: 'quantity',
  unitPrice: 'unit_price',
  amount: 'line_total',
};

export interface InvoiceListConfig {
  source?: string;
  columns?: Partial<InvoiceColumns>;
  status?: string;
  customer?: string;
  filters?: Filter[];
  pageSize?: number;
}

export function invoiceColumns(overrides?: Partial<InvoiceColumns>): InvoiceColumns {
  return { ...DEFAULT_INVOICE_COLUMNS, ...stripUndefined(overrides) };
}

export function invoiceLineColumns(overrides?: Partial<InvoiceLineColumns>): InvoiceLineColumns {
  return { ...DEFAULT_LINE_COLUMNS, ...stripUndefined(overrides) };
}

function stripUndefined<T extends object>(o: T | undefined): Partial<T> {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<T>;
}

/** Table config for the invoice list preset. The id column is always selected so rows can be selected. */
export function invoiceListTable(cfg: InvoiceListConfig = {}): TableConfig {
  const c = invoiceColumns(cfg.columns);
  const filters: Filter[] = [...(cfg.filters ?? [])];
  if (cfg.status) filters.push({ column: c.status, op: '=', value: cfg.status });
  if (cfg.customer) filters.push({ column: c.customer, op: '=', value: cfg.customer });
  const columns = [...new Set([c.id, c.number, c.customer, c.date, c.due, c.amount, c.balance, c.status])];
  return {
    source: cfg.source ?? 'invoices',
    columns,
    ...(filters.length ? { filters } : {}),
    orderBy: [{ column: c.date, dir: 'desc' }],
    pageSize: cfg.pageSize ?? DEFAULT_PAGE_SIZE,
  };
}

/** Display formats for the invoice list/detail. */
export function invoiceFormats(c: InvoiceColumns, l?: InvoiceLineColumns): Record<string, ValueFormat> {
  const f: Record<string, ValueFormat> = { [c.date]: 'date', [c.due]: 'date', [c.amount]: 'currency', [c.balance]: 'currency' };
  if (l) Object.assign(f, { [l.unitPrice]: 'currency', [l.amount]: 'currency', [l.quantity]: 'number' });
  return f;
}

/** Compact header labels so the invoice list fits narrow layouts. */
export function invoiceLabels(c: InvoiceColumns): Record<string, string> {
  return {
    [c.number]: 'Invoice #',
    [c.customer]: 'Customer',
    [c.date]: 'Date',
    [c.due]: 'Due',
    [c.amount]: 'Total',
    [c.balance]: 'Balance',
    [c.status]: 'Status',
  };
}

export function invoiceLineLabels(l: InvoiceLineColumns): Record<string, string> {
  return { [l.line]: 'Line ID', [l.description]: 'Description', [l.quantity]: 'Qty', [l.unitPrice]: 'Unit price', [l.amount]: 'Amount' };
}

export interface InvoiceDetailConfig {
  source?: string;
  linesSource?: string;
  columns?: Partial<InvoiceColumns>;
  lineColumns?: Partial<InvoiceLineColumns>;
}

/** Header + line-item queries for one invoice; null when no id is given. */
export function invoiceDetailSpecs(id: string | null | undefined, cfg: InvoiceDetailConfig = {}): { header: QuerySpec; lines: QuerySpec } | null {
  if (id === null || id === undefined || String(id).trim() === '') return null;
  const c = invoiceColumns(cfg.columns);
  const l = invoiceLineColumns(cfg.lineColumns);
  const value = String(id).trim();
  return {
    header: { source: cfg.source ?? 'invoices', filters: [{ column: c.id, op: '=', value }], limit: 1 },
    lines: {
      source: cfg.linesSource ?? 'invoice_lines',
      select: [l.line, l.description, l.quantity, l.unitPrice, l.amount],
      filters: [{ column: l.invoiceId, op: '=', value }],
      orderBy: [{ column: l.line, dir: 'asc' }],
      limit: 500,
    },
  };
}

export type InvoiceDetailView =
  | { found: false }
  | { found: true; invoice: Record<string, Scalar>; lines: QueryResult };

export function invoiceDetailView(header: QueryResult, lines: QueryResult): InvoiceDetailView {
  const [invoice] = rowsToObjects(header);
  if (!invoice) return { found: false };
  return { found: true, invoice, lines };
}

/** CSS-safe status token, e.g. "Past Due" → "past-due". */
export function statusToken(status: Scalar): string {
  return String(status ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Which rows of a scrolling list are in view: indices `first` to `end` (exclusive) of the rows whose
 * boxes overlap the visible part of the scroll area (below its sticky header). Positions are any
 * consistent coordinates (e.g. getBoundingClientRect). Null when nothing is laid out (hidden, or no
 * layout as in tests).
 */
export function rowsInView(view: { top: number; bottom: number }, rows: { top: number; bottom: number }[]): { first: number; end: number } | null {
  if (view.bottom <= view.top) return null;
  let first = -1;
  let end = -1;
  rows.forEach((r, i) => {
    if (r.bottom <= r.top || r.bottom <= view.top || r.top >= view.bottom) return;
    if (first < 0) first = i;
    end = i + 1;
  });
  return first < 0 ? null : { first, end };
}
