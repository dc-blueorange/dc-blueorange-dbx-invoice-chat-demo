import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_FETCH_CHUNK,
  CHAT_LIMITS,
  chatContext,
  chatRowCount,
  coverageNote,
  TableRowCache,
  tableChatData,
  type QueryFn,
  type QueryResult,
  type QuerySpec,
} from '../src/index.js';

/** A fake source of `total` rows [i] that honours limit/offset/filters and counts. */
function source(total: number, opts: { failCount?: boolean; maxRows?: number } = {}) {
  const calls: QuerySpec[] = [];
  const query = vi.fn<QueryFn>(async (spec) => {
    calls.push(spec);
    if (spec.aggregates) {
      if (opts.failCount) throw new Error('count failed');
      return { columns: [{ name: 'n', type: 'LONG' }], rows: [[total]], truncated: false } satisfies QueryResult;
    }
    const offset = spec.offset ?? 0;
    let n = Math.max(0, Math.min(spec.limit ?? total, total - offset));
    let truncated = false;
    if (opts.maxRows && n > opts.maxRows) {
      n = opts.maxRows;
      truncated = true;
    }
    return { columns: [{ name: 'i', type: 'LONG' }], rows: Array.from({ length: n }, (_, k) => [offset + k]), truncated };
  });
  return { query, calls, rowCalls: () => calls.filter((c) => !c.aggregates) };
}

const cfg = { source: 'invoices', columns: ['i'], filters: [{ column: 'status', op: '=' as const, value: 'Open' }], orderBy: [{ column: 'i', dir: 'desc' as const }], pageSize: 12 };

describe('TableRowCache', () => {
  it('fetches the requested rows from the top with the table filters and sort, plus the total', async () => {
    const { query, calls, rowCalls } = source(70_510);
    const got = await new TableRowCache().get(query, cfg, null, 240);
    expect(got.rows).toHaveLength(240);
    expect(got.rows[0]).toEqual([0]);
    expect(got.total).toBe(70_510);
    expect(got.hasMore).toBe(true);
    expect(rowCalls()).toEqual([{ source: 'invoices', select: ['i'], filters: cfg.filters, orderBy: cfg.orderBy, limit: 241, offset: 0 }]);
    expect(calls.find((c) => c.aggregates)).toEqual({ source: 'invoices', filters: cfg.filters, aggregates: [{ fn: 'count', as: 'n' }] });
  });

  it('uses the clicked sort instead of the default', async () => {
    const { query, rowCalls } = source(10);
    await new TableRowCache().get(query, cfg, { column: 'x', dir: 'asc' }, 5);
    expect(rowCalls()[0]!.orderBy).toEqual([{ column: 'x', dir: 'asc' }]);
  });

  it('returns everything, with hasMore false, when the table is smaller than asked', async () => {
    const { query } = source(144);
    const got = await new TableRowCache().get(query, cfg, null, 240);
    expect(got).toMatchObject({ total: 144, hasMore: false });
    expect(got.rows).toHaveLength(144);
  });

  it('fetches in chunks and continues after a server-truncated chunk', async () => {
    const { query, rowCalls } = source(5_000, { maxRows: 300 });
    const got = await new TableRowCache().get(query, cfg, null, 1_000);
    expect(got.rows).toHaveLength(1_000);
    expect(got.rows.at(-1)).toEqual([999]);
    expect(rowCalls().every((c) => (c.limit ?? 0) <= CHAT_FETCH_CHUNK)).toBe(true);
    expect(rowCalls().map((c) => c.offset)).toEqual([0, 300, 600, 900]);
  });

  it('extends the cached rows instead of re-fetching, and starts over when the table changes', async () => {
    const { query, rowCalls } = source(70_510);
    const cache = new TableRowCache();
    await cache.get(query, cfg, null, 240);
    await cache.get(query, cfg, null, 240);
    expect(rowCalls()).toHaveLength(1);
    expect(query.mock.calls.filter(([s]) => s.aggregates)).toHaveLength(1);
    const more = await cache.get(query, cfg, null, 480);
    expect(more.rows).toHaveLength(480);
    expect(rowCalls().map((c) => c.offset)).toEqual([0, 241]);
    await cache.get(query, { ...cfg, filters: [] }, null, 240);
    expect(rowCalls().at(-1)).toMatchObject({ offset: 0 });
    expect(rowCalls().at(-1)!.filters).toBeUndefined();
  });

  it('still returns rows when the count fails (total unknown)', async () => {
    const { query } = source(1_000, { failCount: true });
    const got = await new TableRowCache().get(query, cfg, null, 240);
    expect(got).toMatchObject({ total: null, hasMore: true });
  });

  it('propagates aborts', async () => {
    const { query } = source(1_000);
    const controller = new AbortController();
    controller.abort();
    await expect(new TableRowCache().get(query, cfg, null, 10, controller.signal)).rejects.toThrow();
  });
});

describe('tableChatData', () => {
  const base = { widget: 'dbx-invoice-list', title: 'All invoices', columns: ['Invoice'], page: 2, pageSize: 12, sort: { column: 'invoice_date', dir: 'desc' as const }, label: (c: string) => (c === 'invoice_date' ? 'Invoice date' : c) };

  it('says how many rows were provided out of the total, and what is on screen', () => {
    const d = tableChatData({ ...base, rows: Array.from({ length: 240 }, (_, i) => [`INV-${i}`]), total: 70_510, hasMore: true });
    expect(d.snapshot.summary).toBe(
      'Rows 1–240 of 70,510 provided, in the sort order below; the other 70,270 rows were not provided. On screen: page 3 (rows 25–36). Sorted by Invoice date descending.',
    );
    expect(d.coverage).toEqual({ title: 'All invoices', included: 240, total: 70_510, complete: false });
  });

  it('says all rows were provided when complete', () => {
    const d = tableChatData({ ...base, page: 0, rows: [['a'], ['b']], total: 2, hasMore: false, filters: [{ column: 'customer_id', op: '=', value: 7 }] });
    expect(d.snapshot.summary).toBe('All 2 rows provided. On screen: page 1 (rows 1–12). Sorted by Invoice date descending. Filtered: customer_id = 7.');
    expect(d.coverage).toMatchObject({ complete: true, total: 2 });
  });

  it('handles an unknown total', () => {
    const d = tableChatData({ ...base, rows: [['a']], total: null, hasMore: true });
    expect(d.snapshot.summary).toMatch(/^Rows 1–1 provided, in the sort order below; more rows exist that were not provided\./);
  });
});

describe('chatContext and coverageNote', () => {
  it('reports coverage after trimming and offers more only when it would help', () => {
    const rows = Array.from({ length: 240 }, (_, i) => [`row ${i}`]);
    const table = tableChatData({ widget: 'dbx-table', title: 'Payments', columns: ['a'], rows, total: 68_022, hasMore: true, page: 0, pageSize: 12 });
    const kpi = { snapshot: { widget: 'dbx-kpi', title: 'Open AR', columns: ['Open AR'], rows: [['$1']] } };
    const { context, coverage } = chatContext([kpi, table], 'q', []);
    expect(context).toHaveLength(2);
    expect(coverage).toEqual([{ title: 'Payments', included: 240, total: 68_022, complete: false }]);
    expect(coverageNote(context.length, coverage)).toEqual({ text: 'Answers use data from 2 widgets on this page. Payments: 240 of 68,022 rows.', canFetchMore: true });
  });

  it('marks a table trimmed to the budget, and then offers no more', () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => [`${'x'.repeat(190)} ${i}`, 'y'.repeat(150)]);
    const table = tableChatData({ widget: 'dbx-table', title: 'Big', columns: ['a', 'b'], rows, total: 9_999, hasMore: true, page: 0 });
    const { coverage } = chatContext([table], 'q', []);
    expect(coverage[0]!.trimmed).toBe(true);
    expect(coverage[0]!.included).toBeLessThan(2_000);
    const note = coverageNote(1, coverage);
    expect(note.text).toMatch(/Big: [\d,]+ of 9,999 rows \(trimmed to fit\)\./);
    expect(note.canFetchMore).toBe(false);
  });

  it('says nothing extra when every table is complete', () => {
    expect(coverageNote(1, [{ title: 'T', included: 5, total: 5, complete: true }])).toEqual({ text: 'Answers use data from 1 widget on this page.', canFetchMore: false });
  });

  it('chatRowCount multiplies pages by page size, capped at the per-widget limit', () => {
    expect(chatRowCount(20, 12)).toBe(240);
    expect(chatRowCount(20, undefined)).toBe(500);
    expect(chatRowCount(400, 25)).toBe(CHAT_LIMITS.rowsPerWidget);
  });
});

describe('TableRowCache concurrency', () => {
  it('serialises overlapping calls so rows are never fetched or appended twice', async () => {
    const { query, rowCalls } = source(1_000);
    const cache = new TableRowCache();
    const [a, b] = await Promise.all([cache.get(query, cfg, null, 240), cache.get(query, cfg, null, 240)]);
    expect(a.rows).toEqual(b.rows);
    expect(a.rows.map((r) => r[0])).toEqual(Array.from({ length: 240 }, (_, i) => i));
    expect(rowCalls()).toHaveLength(1);
  });

  it('an aborted call does not break the next one', async () => {
    const { query } = source(1_000);
    const cache = new TableRowCache();
    const controller = new AbortController();
    controller.abort();
    await expect(cache.get(query, cfg, null, 10, controller.signal)).rejects.toThrow();
    await expect(cache.get(query, cfg, null, 10)).resolves.toMatchObject({ hasMore: true });
  });
});
