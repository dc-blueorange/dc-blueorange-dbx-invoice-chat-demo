import { describe, expect, it } from 'vitest';
import {
  CHART_ALIAS,
  KPI_ALIAS,
  QueryValidationError,
  chartGeometry,
  chartPoints,
  chartSpec,
  columnFormat,
  invoiceDetailSpecs,
  invoiceDetailView,
  invoiceLabels,
  invoiceLineLabels,
  invoiceListTable,
  SAMPLE_STATUSES,
  DEFAULT_INVOICE_COLUMNS,
  DEFAULT_LINE_COLUMNS,
  kpiSpec,
  kpiValue,
  nextSort,
  parseAgg,
  parseFilters,
  parseFormats,
  parseIntAttr,
  parseList,
  parseOrderBy,
  rowsToObjects,
  sampleTables,
  statusToken,
  tableSpec,
  tableView,
  batchSize,
  effectiveSort,
  listStatus,
  nextListCount,
  DEFAULT_PAGE_SIZE,
  MAX_LIST_ROWS,
  validateQuerySpec,
  type QueryResult,
} from '../src/index.js';

const result = (columns: [string, string][], rows: QueryResult['rows'], truncated = false): QueryResult => ({
  columns: columns.map(([name, type]) => ({ name, type })),
  rows,
  truncated,
});

describe('attribute parsing', () => {
  it('parseList', () => {
    expect(parseList(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(parseList('')).toBeUndefined();
    expect(parseList(null)).toBeUndefined();
  });

  it('parseFilters validates JSON and shape', () => {
    expect(parseFilters('[{"column":"status","op":"=","value":"OPEN"}]')).toEqual([{ column: 'status', op: '=', value: 'OPEN' }]);
    expect(parseFilters('  ')).toBeUndefined();
    expect(() => parseFilters('{oops')).toThrow(/not valid JSON/);
    expect(() => parseFilters('{"column":"a"}')).toThrow(/JSON array/);
    expect(() => parseFilters('[{"column":"a b","op":"=","value":1}]')).toThrow(QueryValidationError);
  });

  it('parseOrderBy', () => {
    expect(parseOrderBy('due_date desc, customer_name')).toEqual([
      { column: 'due_date', dir: 'desc' },
      { column: 'customer_name', dir: 'asc' },
    ]);
    expect(parseOrderBy('a DESC')).toEqual([{ column: 'a', dir: 'desc' }]);
    expect(() => parseOrderBy('a sideways')).toThrow(/invalid direction/);
    expect(parseOrderBy(undefined)).toBeUndefined();
  });

  it('parseFormats / parseIntAttr / parseAgg', () => {
    expect(parseFormats('amount:currency, d:date')).toEqual({ amount: 'currency', d: 'date' });
    expect(() => parseFormats('amount:money')).toThrow(/invalid entry/);
    expect(parseIntAttr('10', 25, 1, 500)).toBe(10);
    expect(parseIntAttr('9999', 25, 1, 500)).toBe(500);
    expect(parseIntAttr('abc', 25, 1, 500)).toBe(25);
    expect(parseIntAttr(null, 25, 1, 500)).toBe(25);
    expect(parseAgg('SUM')).toBe('sum');
    expect(parseAgg(undefined)).toBeUndefined();
    expect(() => parseAgg('median')).toThrow(/agg must be/);
  });
});

describe('table', () => {
  const cfg = { source: 'invoices', columns: ['a', 'b'], pageSize: 2, orderBy: [{ column: 'a', dir: 'desc' as const }] };

  it('builds the list query without LIMIT/OFFSET (the row cache adds them)', () => {
    expect(tableSpec(cfg, { sort: null })).toEqual({ source: 'invoices', select: ['a', 'b'], orderBy: [{ column: 'a', dir: 'desc' }] });
    expect(tableSpec(cfg, { sort: { column: 'b', dir: 'asc' } })).toMatchObject({ orderBy: [{ column: 'b', dir: 'asc' }] });
    expect(tableSpec({ source: 's' }, { sort: null })).toEqual({ source: 's' });
    // Specs produced by builders are always valid on the server.
    expect(() => validateQuerySpec(tableSpec(cfg, { sort: null }))).not.toThrow();
    expect(effectiveSort(cfg, { sort: null })).toEqual({ column: 'a', dir: 'desc' });
    expect(effectiveSort(cfg, { sort: { column: 'b', dir: 'asc' } })).toEqual({ column: 'b', dir: 'asc' });
  });

  it('asks for one batch more, up to the list cap', () => {
    expect(batchSize({ source: 's' })).toBe(DEFAULT_PAGE_SIZE);
    expect(nextListCount(cfg, 0)).toBe(2);
    expect(nextListCount(cfg, 4)).toBe(6);
    expect(nextListCount({ source: 's', pageSize: 500 }, MAX_LIST_ROWS - 100)).toBe(MAX_LIST_ROWS);
  });

  it('derives the list view and its footer', () => {
    const cols = [{ name: 'a', type: 'INT' }];
    const v = tableView({ columns: cols, rows: [[1], [2]], total: 1234, hasMore: true });
    expect(v).toMatchObject({ hasMore: true, capped: false, limited: false, total: 1234 });
    expect(listStatus(v, false)).toBe('Showing 2 of 1,234 rows');
    expect(listStatus(v, true)).toBe('Showing 2 of 1,234 rows · Loading…');
    const all = tableView({ columns: cols, rows: [[1]], total: 1, hasMore: false });
    expect(listStatus(all, false)).toBe('Showing 1 row');
    const capped = tableView({ columns: cols, rows: [[1], [2]], total: 5000, hasMore: true, capped: true });
    expect(capped).toMatchObject({ hasMore: false, capped: true });
    expect(listStatus(capped, false)).toMatch(/^Showing 2 of 5,000 rows\. The server row limit stopped the list/);
    const rows = Array.from({ length: MAX_LIST_ROWS }, (_, i) => [i]);
    const limited = tableView({ columns: cols, rows, total: 70000, hasMore: true });
    expect(limited).toMatchObject({ hasMore: false, limited: true });
    expect(listStatus(limited, false)).toMatch(/^Showing 5,000 of 70,000 rows\. The list stops at 5,000 rows/);
  });

  it('cycles sort state', () => {
    expect(nextSort(null, 'a')).toEqual({ column: 'a', dir: 'asc' });
    expect(nextSort({ column: 'a', dir: 'asc' }, 'a')).toEqual({ column: 'a', dir: 'desc' });
    expect(nextSort({ column: 'a', dir: 'desc' }, 'a')).toBeNull();
    expect(nextSort({ column: 'a', dir: 'desc' }, 'b')).toEqual({ column: 'b', dir: 'asc' });
  });

  it('columnFormat prefers overrides then temporal types', () => {
    expect(columnFormat({ name: 'x', type: 'DATE' })).toBe('date');
    expect(columnFormat({ name: 'x', type: 'DATE' }, { x: 'text' })).toBe('text');
    expect(columnFormat({ name: 'x', type: 'INT' })).toBe('auto');
  });

  it('rowsToObjects', () => {
    expect(rowsToObjects(result([['a', 'INT'], ['b', 'STRING']], [[1, 'x']]))).toEqual([{ a: 1, b: 'x' }]);
  });
});

describe('kpi', () => {
  it('builds an aggregate spec', () => {
    const spec = kpiSpec({ source: 'invoices', agg: 'sum', column: 'balance_due', filters: [{ column: 'status', op: '=', value: 'OPEN' }] });
    expect(spec).toEqual({
      source: 'invoices',
      aggregates: [{ fn: 'sum', column: 'balance_due', as: KPI_ALIAS }],
      filters: [{ column: 'status', op: '=', value: 'OPEN' }],
    });
    expect(kpiSpec({ source: 's', agg: 'count' }).aggregates).toEqual([{ fn: 'count', as: KPI_ALIAS }]);
    expect(() => validateQuerySpec(spec)).not.toThrow();
  });

  it('extracts a value, or null for empty / NULL aggregates', () => {
    expect(kpiValue(result([[KPI_ALIAS, 'DECIMAL']], [[12.5]]))).toBe(12.5);
    expect(kpiValue(result([[KPI_ALIAS, 'DECIMAL']], [['7']]))).toBe(7);
    expect(kpiValue(result([[KPI_ALIAS, 'DECIMAL']], [[null]]))).toBeNull();
    expect(kpiValue(result([[KPI_ALIAS, 'DECIMAL']], []))).toBeNull();
  });
});

describe('chart', () => {
  it('builds grouped specs with sensible default ordering', () => {
    const bar = chartSpec({ source: 'invoices', type: 'bar', x: 'customer_name', y: 'balance_due', agg: 'sum', limit: 10 });
    expect(bar).toEqual({
      source: 'invoices',
      select: ['customer_name'],
      groupBy: ['customer_name'],
      aggregates: [{ fn: 'sum', column: 'balance_due', as: CHART_ALIAS }],
      orderBy: [{ column: CHART_ALIAS, dir: 'desc' }],
      limit: 11, // one beyond the limit, to tell whether more categories exist
    });
    expect(() => validateQuerySpec(bar)).not.toThrow();

    const line = chartSpec({ source: 's', type: 'line', x: 'month', y: 'amt', agg: 'sum' });
    expect(line.orderBy).toEqual([{ column: 'month', dir: 'desc' }]); // latest N periods
    expect(line.limit).toBe(51);
    expect(chartSpec({ source: 's', type: 'line', x: 'm', y: 'v', orderBy: [{ column: 'm', dir: 'asc' }] }).orderBy).toEqual([{ column: 'm', dir: 'asc' }]);
    expect(chartSpec({ source: 's', type: 'bar', x: 'c', y: 'v', limit: 0 }).limit).toBe(2);
    expect(chartSpec({ source: 's', type: 'bar', x: 'c', y: 'v', limit: 9999 }).limit).toBe(501);

    // orderBy on the y column is rewritten to the aggregate alias
    const sorted = chartSpec({ source: 's', type: 'bar', x: 'c', y: 'amt', agg: 'sum', orderBy: [{ column: 'amt', dir: 'asc' }] });
    expect(sorted.orderBy).toEqual([{ column: CHART_ALIAS, dir: 'asc' }]);

    expect(chartSpec({ source: 's', type: 'bar', x: 'c', agg: 'count' }).aggregates).toEqual([{ fn: 'count', as: CHART_ALIAS }]);
    expect(chartSpec({ source: 's', type: 'bar', x: 'c', y: 'v' })).toEqual({ source: 's', select: ['c', 'v'], limit: 51 });
    expect(() => chartSpec({ source: 's', type: 'bar', x: 'c' })).toThrow(/y is required/);
    expect(() => chartSpec({ source: 's', type: 'bar', x: 'c', agg: 'sum' })).toThrow(/requires y/);
  });

  it('maps rows to points', () => {
    const cfg = { source: 's', type: 'bar' as const, x: 'c', y: 'v', agg: 'sum' as const };
    const pts = chartPoints(result([['c', 'STRING'], [CHART_ALIAS, 'DECIMAL']], [['A', 10], [null, '5'], ['C', null]]), cfg);
    expect(pts).toEqual([
      { label: 'A', value: 10 },
      { label: '(null)', value: 5 },
      { label: 'C', value: null },
    ]);
  });

  it('labels date and timestamp x values in UTC', () => {
    const cfg = { source: 's', type: 'line' as const, x: 'month', y: 'v', orderBy: [{ column: 'month', dir: 'asc' as const }] };
    const monthly = chartPoints(result([['month', 'TIMESTAMP'], ['v', 'DECIMAL']], [['2025-01-01T00:00:00.000Z', 1], ['2025-02-01T00:00:00.000Z', 2]]), cfg, { locale: 'en-US' });
    expect(monthly.map((p) => p.label)).toEqual(['Jan 2025', 'Feb 2025']);
    const daily = chartPoints(result([['month', 'DATE'], ['v', 'INT']], [['2025-01-31', 1], ['2025-02-01', 2]]), cfg, { locale: 'en-US' });
    expect(daily.map((p) => p.label)).toEqual(['Jan 31, 2025', 'Feb 1, 2025']);
    const ntz = chartPoints(result([['month', 'TIMESTAMP_NTZ'], ['v', 'INT']], [['2025-01-01T00:00:00.000', 1], ['2025-02-01 00:00:00', 2]]), cfg, { locale: 'en-US' });
    expect(ntz.map((p) => p.label)).toEqual(['Jan 2025', 'Feb 2025']);
    const text = chartPoints(result([['month', 'STRING'], ['v', 'INT']], [['2025-01-01T00:00:00.000Z', 1]]), cfg);
    expect(text[0]!.label).toBe('2025-01-01T00:00:00.000Z');
  });

  it('plots default-ordered line points oldest to newest', () => {
    const cfg = { source: 's', type: 'line' as const, x: 'm', y: 'v' };
    const pts = chartPoints(result([['m', 'STRING'], ['v', 'INT']], [['2026-03', 3], ['2026-02', 2], ['2026-01', 1]]), cfg);
    expect(pts.map((p) => p.label)).toEqual(['2026-01', '2026-02', '2026-03']);
    const asc = chartPoints(result([['m', 'STRING'], ['v', 'INT']], [['a', 1], ['b', 2]]), { ...cfg, orderBy: [{ column: 'm', dir: 'asc' }] });
    expect(asc.map((p) => p.label)).toEqual(['a', 'b']);
  });

  it('lays out bars from the zero line, including negatives', () => {
    const g = chartGeometry(
      [{ label: 'A', value: 100 }, { label: 'B', value: -50 }, { label: 'C', value: null }],
      { type: 'bar', width: 400, height: 200, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    );
    expect(g.bars).toHaveLength(3);
    const [a, b, c] = g.bars;
    expect(a!.y + a!.height).toBeCloseTo(g.zeroY);
    expect(b!.y).toBeCloseTo(g.zeroY);
    expect(c!.height).toBe(0);
    expect(g.yTicks.length).toBeGreaterThan(2);
    expect(g.linePath).toBe('');
  });

  it('draws a line that breaks on nulls and thins x labels', () => {
    const points = Array.from({ length: 30 }, (_, i) => ({ label: `Long label number ${i}`, value: i === 10 ? null : i }));
    const g = chartGeometry(points, { type: 'line', width: 300, height: 150 });
    expect(g.dots).toHaveLength(29);
    expect(g.linePath.match(/M/g)).toHaveLength(2);
    expect(g.xLabels.length).toBeLessThan(points.length);
    expect(g.xLabels[0]!.label.endsWith('…')).toBe(true);
    expect(g.xLabels[0]!.full).toBe("Long label number 0");
  });

  it('handles an empty series', () => {
    const g = chartGeometry([], { type: 'bar', width: 300, height: 150 });
    expect(g.bars).toEqual([]);
    expect(g.xLabels).toEqual([]);
  });
});

describe('invoices', () => {
  it('applies a documented column map (logical key -> column name)', () => {
    const t = invoiceListTable({ columns: JSON.parse('{"number":"inv_no","balance":"open_amount"}') });
    expect(t.columns).toEqual(expect.arrayContaining(['inv_no', 'open_amount']));
    expect(t.columns).not.toContain('invoice_number');
  });

  it('labels invoice and line columns by their mapped names', () => {
    expect(invoiceLabels(DEFAULT_INVOICE_COLUMNS)).toMatchObject({ invoice_number: 'Invoice #', balance_due: 'Balance', status: 'Status' });
    expect(invoiceLabels({ ...DEFAULT_INVOICE_COLUMNS, balance: 'open_amount' })).toMatchObject({ open_amount: 'Balance' });
    expect(invoiceLabels(DEFAULT_INVOICE_COLUMNS)).not.toHaveProperty('invoice_id');
    expect(invoiceLineLabels({ ...DEFAULT_LINE_COLUMNS, unitPrice: 'price' })).toMatchObject({ invoice_line_id: 'Line ID', price: 'Unit price', line_total: 'Amount' });
  });

  it('builds the invoice list table with status/customer filters and column overrides', () => {
    const t = invoiceListTable({ status: 'OPEN', customer: 'Acme', columns: { balance: 'open_amount' }, pageSize: 10 });
    expect(t.source).toBe('invoices');
    expect(t.columns).toContain('open_amount');
    expect(t.columns).toContain('invoice_id');
    expect(t.filters).toEqual([
      { column: 'status', op: '=', value: 'OPEN' },
      { column: 'customer_name', op: '=', value: 'Acme' },
    ]);
    expect(t.orderBy).toEqual([{ column: 'invoice_date', dir: 'desc' }]);
    expect(invoiceListTable().filters).toBeUndefined();
  });

  it('builds detail specs, or null for a missing id', () => {
    expect(invoiceDetailSpecs('')).toBeNull();
    expect(invoiceDetailSpecs(undefined)).toBeNull();
    const specs = invoiceDetailSpecs(' INV-1 ', { linesSource: 'lines', lineColumns: { invoiceId: 'inv' } })!;
    expect(specs.header).toEqual({ source: 'invoices', filters: [{ column: 'invoice_id', op: '=', value: 'INV-1' }], limit: 1 });
    expect(specs.lines.source).toBe('lines');
    expect(specs.lines.filters).toEqual([{ column: 'inv', op: '=', value: 'INV-1' }]);
    expect(() => validateQuerySpec(specs.lines)).not.toThrow();
  });

  it('detects not-found', () => {
    const empty = result([['invoice_id', 'STRING']], []);
    expect(invoiceDetailView(empty, empty)).toEqual({ found: false });
    const found = invoiceDetailView(result([['invoice_id', 'STRING']], [['INV-1']]), empty);
    expect(found).toMatchObject({ found: true, invoice: { invoice_id: 'INV-1' } });
  });

  it('statusToken', () => {
    expect(statusToken('PAST_DUE')).toBe('past-due');
    expect(statusToken('Partially Paid')).toBe('partially-paid');
    expect(statusToken('Written Off')).toBe('written-off');
    expect(statusToken(null)).toBe('');
  });
});

describe('sample data', () => {
  const REAL_SHAPE: Record<string, [string, string][]> = {
    invoices: [['invoice_id', 'LONG'], ['invoice_number', 'STRING'], ['customer_name', 'STRING'], ['bill_to_customer_name', 'STRING'], ['invoice_date', 'DATE'], ['due_date', 'DATE'], ['total_amount', 'DECIMAL'], ['balance_due', 'DECIMAL'], ['status', 'STRING'], ['aging_bucket', 'STRING'], ['days_past_due', 'LONG']],
    invoice_lines: [['invoice_line_id', 'LONG'], ['invoice_id', 'LONG'], ['description', 'STRING'], ['quantity', 'LONG'], ['unit_price', 'DECIMAL'], ['line_amount', 'DECIMAL'], ['line_total', 'DECIMAL']],
    payments: [['payment_reference', 'STRING'], ['invoice_id', 'LONG'], ['payment_date', 'DATE'], ['amount', 'DECIMAL'], ['payment_method', 'STRING']],
    customers: [['customer_id', 'LONG'], ['customer_name', 'STRING'], ['bill_to_customer_id', 'LONG']],
    ar_aging: [['bill_to_customer_name', 'STRING'], ['total_open', 'DECIMAL'], ['current_amt', 'DECIMAL'], ['past_due_1_30', 'DECIMAL'], ['past_due_90_plus', 'DECIMAL'], ['overdue_invoice_count', 'LONG']],
    monthly_sales: [['month', 'TIMESTAMP'], ['invoices', 'LONG'], ['sales_excl_tax', 'DECIMAL'], ['sales_incl_tax', 'DECIMAL'], ['gross_profit', 'DECIMAL']],
  };

  it('mirrors the real dbx_demos.invoices column names and types, keyed by logical source', () => {
    const t = sampleTables();
    expect(Object.keys(t).sort()).toEqual(Object.keys(REAL_SHAPE).sort());
    for (const [source, cols] of Object.entries(REAL_SHAPE)) {
      const actual = new Map(t[source]!.columns.map((c) => [c.name, c.type]));
      for (const [name, type] of cols) expect([source, name, actual.get(name)]).toEqual([source, name, type]);
    }
    for (const table of Object.values(t)) for (const row of table.rows) expect(row).toHaveLength(table.columns.length);
    expect(sampleTables()).toBe(t);
  });

  it('is internally consistent and uses the real status values', () => {
    const t = sampleTables();
    const inv = rowsToObjects(t.invoices!);
    expect(inv.length).toBe(140);
    expect(new Set(inv.map((r) => r.status))).toEqual(new Set(SAMPLE_STATUSES));
    expect(inv[0]!.invoice_number).toMatch(/^INV-\d{6}$/);
    for (const r of inv) {
      const settled = (r.amount_paid as number) + (r.written_off_amount as number) + (r.balance_due as number);
      expect(settled).toBeCloseTo(r.total_amount as number, 2);
      if (r.status === 'Overdue') expect(r.days_past_due as number).toBeGreaterThan(0);
    }
    const lines = rowsToObjects(t.invoice_lines!);
    for (const head of inv.slice(0, 20)) {
      const sum = lines.filter((l) => l.invoice_id === head.invoice_id).reduce((s, l) => s + (l.line_total as number), 0);
      expect(sum).toBeCloseTo(head.total_amount as number, 2);
    }
    const months = t.monthly_sales!.rows.map((r) => r[0] as string);
    expect(months[0]).toMatch(/^\d{4}-\d{2}-01T00:00:00\.000Z$/);
    expect([...months].sort()).toEqual(months);
  });
});
