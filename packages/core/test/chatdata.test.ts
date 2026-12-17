import { describe, expect, it, vi } from 'vitest';
import {
  fallbackChatData,
  chartLimitNote,
  CHAT_FETCH_CHUNK,
  loadPickerOptions,
  PICKER_MAX_OPTIONS,
  CHAT_LIMITS,
  chatContext,
  chatRowCount,
  coverageNote,
  TableRowCache,
  tableChatData,
  type QueryFn,
  type QueryResult,
  type QuerySpec,
  type Cell,
  chartPoints,
  chartSpec,
} from '../src/index.js';

/** A fake source of `total` rows [i] that honours limit/offset/filters and counts. */
function source(total: number, opts: { failCount?: boolean; maxRows?: number } = {}) {
  const calls: QuerySpec[] = [];
  const query = vi.fn<QueryFn>(async (spec) => {
    calls.push(spec);
    if (spec.aggregates && !spec.groupBy) {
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
    // Every selected column (default: one column "i") holds the row number; grouped queries add a count.
    const names = spec.select ?? ['i'];
    const extra = spec.aggregates?.map((a) => a.as) ?? [];
    return {
      columns: [...names, ...extra].map((name) => ({ name, type: 'LONG' })),
      rows: Array.from({ length: n }, (_, k) => [...names.map(() => offset + k), ...extra.map(() => 1)]),
      truncated,
    };
  });
  return { query, calls, rowCalls: () => calls.filter((c) => !c.aggregates && c.offset !== undefined), probes: () => calls.filter((c) => !c.aggregates && c.offset === undefined) };
}

const cfg = { source: 'invoices', columns: ['i'], filters: [{ column: 'status', op: '=' as const, value: 'Open' }], orderBy: [{ column: 'i', dir: 'desc' as const }], pageSize: 12 };

describe('TableRowCache', () => {
  it('fetches the requested rows from the top with the table filters and sort, plus the total', async () => {
    const { query, calls, rowCalls, probes } = source(70_510);
    const got = await new TableRowCache().get(query, cfg, null, 240);
    expect(got.rows).toHaveLength(240);
    expect(got.rows[0]).toEqual([0]);
    expect(got.total).toBe(70_510);
    expect(got.hasMore).toBe(true);
    expect(rowCalls()).toEqual([{ source: 'invoices', select: ['i'], filters: cfg.filters, orderBy: cfg.orderBy, limit: 241, offset: 0 }]);
    expect(probes()).toEqual([{ source: 'invoices', select: ['i'], filters: cfg.filters, orderBy: cfg.orderBy, limit: 1 }]);
    expect(calls.find((c) => c.aggregates)).toEqual({ source: 'invoices', filters: cfg.filters, aggregates: [{ fn: 'count', as: 'n' }] });
  });

  it('uses the clicked sort instead of the default', async () => {
    const { query, rowCalls } = source(10);
    await new TableRowCache().get(query, cfg, { column: 'x', dir: 'asc' }, 5);
    expect(rowCalls()[0]!.orderBy).toEqual([{ column: 'x', dir: 'asc' }, { column: 'i', dir: 'asc' }]);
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
  const base = { widget: 'dbx-invoice-list', title: 'All invoices', columns: ['Invoice'], loaded: 36, sort: { column: 'invoice_date', dir: 'desc' as const }, label: (c: string) => (c === 'invoice_date' ? 'Invoice date' : c) };

  it('says how many rows were provided out of the total, and what the list has loaded', () => {
    const d = tableChatData({ ...base, rows: Array.from({ length: 240 }, (_, i) => [`INV-${i}`]), total: 70_510, hasMore: true });
    expect(d.snapshot.summary).toBe(
      'Rows 1–240 of 70,510 provided, in the sort order below; the other 70,270 rows were not provided. The list on screen has loaded rows 1–36. Sorted by Invoice date descending.',
    );
    expect(d.coverage).toEqual({ title: 'All invoices', included: 240, total: 70_510, complete: false });
  });

  it('says all rows were provided when complete', () => {
    const d = tableChatData({ ...base, loaded: 2, rows: [['a'], ['b']], total: 2, hasMore: false, filters: [{ column: 'customer_id', op: '=', value: 7 }] });
    expect(d.snapshot.summary).toBe('All 2 rows provided. The list on screen has loaded rows 1–2. Sorted by Invoice date descending. Filtered: customer_id = 7.');
    expect(d.coverage).toMatchObject({ complete: true, total: 2 });
  });

  it('handles an unknown total', () => {
    const d = tableChatData({ ...base, rows: [['a']], total: null, hasMore: true });
    expect(d.snapshot.summary).toMatch(/^Rows 1–1 provided, in the sort order below; more rows exist that were not provided\./);
  });

  it('names the rows in view, and says when the list has loaded more than was provided', () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`INV-${i}`]);
    const d = tableChatData({ ...base, rows, total: 100, hasMore: true, loaded: 30, inView: { first: 20, rows: [['INV-20'], ['INV-21']] } });
    expect(d.snapshot.summary).toContain('The list on screen has loaded rows 1–30, not all of which were provided; rows 21–22 are in view.');
    expect(d.onScreen).toMatchObject({ title: 'All invoices (in view)', rows: [['INV-20'], ['INV-21']] });
    expect(d.visibleEnd).toBe(22);
  });
});

describe('chatContext and coverageNote', () => {
  it('reports coverage after trimming and offers more only when it would help', () => {
    const rows = Array.from({ length: 240 }, (_, i) => [`row ${i}`]);
    const table = tableChatData({ widget: 'dbx-table', title: 'Payments', columns: ['a'], rows, total: 68_022, hasMore: true, loaded: 12 });
    const kpi = { snapshot: { widget: 'dbx-kpi', title: 'Open AR', columns: ['Open AR'], rows: [['$1']] } };
    const { context, coverage } = chatContext([kpi, table], 'q', []);
    expect(context).toHaveLength(2);
    expect(coverage).toEqual([{ title: 'Payments', included: 240, total: 68_022, complete: false }]);
    expect(coverageNote(context.length, coverage)).toEqual({ text: 'Answers use data from 2 widgets on this page. Payments: 240 of 68,022 rows.', canFetchMore: true });
  });

  it('marks a table trimmed to the budget, and then offers no more', () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => [`${'x'.repeat(190)} ${i}`, 'y'.repeat(150)]);
    const table = tableChatData({ widget: 'dbx-table', title: 'Big', columns: ['a', 'b'], rows, total: 9_999, hasMore: true, loaded: 50 });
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

  it('chatRowCount multiplies batches by batch size, capped at the per-widget limit', () => {
    expect(chatRowCount(20, 12)).toBe(240);
    expect(chatRowCount(20, undefined)).toBe(1_000);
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

  it('a call for another sort starts at once instead of waiting behind a long fetch for the old one', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { query: inner } = source(1_000);
    const query: QueryFn = async (spec, o) => {
      if (!spec.aggregates && spec.orderBy?.[0]?.dir === 'desc' && (spec.limit ?? 0) > 100) await held;
      return inner(spec, o);
    };
    const cache = new TableRowCache();
    const slow = cache.get(query, cfg, null, 400); // the default sort (desc), held
    const resorted = await cache.get(query, cfg, { column: 'i', dir: 'asc' }, 10);
    expect(resorted.rows.map((r) => r[0])).toEqual(Array.from({ length: 10 }, (_, i) => i));
    release();
    await expect(slow).resolves.toMatchObject({ hasMore: true });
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

describe('review fixes', () => {
  it('adds every other column as a tie-breaker so chunks never repeat or skip rows that tie on the sort', async () => {
    const { query, rowCalls } = source(1_000);
    await new TableRowCache().get(query, { ...cfg, columns: ['payment_date', 'payment_id', 'amount'], orderBy: [{ column: 'payment_date', dir: 'desc' }] }, null, 10);
    expect(rowCalls()[0]!.orderBy).toEqual([
      { column: 'payment_date', dir: 'desc' },
      { column: 'payment_id', dir: 'asc' },
      { column: 'amount', dir: 'asc' },
    ]);
  });

  it('learns the columns with a one-row probe when the table does not list them, skipping unsortable types', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[3]], truncated: false };
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'tags', type: 'ARRAY<STRING>' }, { name: 'day', type: 'DATE' }], rows: [[1, null, 'd']].slice(0, spec.limit), truncated: false };
    };
    await new TableRowCache().get(query, { source: 't', orderBy: [{ column: 'day', dir: 'desc' }] }, null, 5);
    const rows = calls.filter((c) => !c.aggregates);
    expect(rows[0]).toMatchObject({ limit: 1 });
    expect(rows[0]!.orderBy).toEqual([{ column: 'day', dir: 'desc' }]);
    expect(rows[1]!.orderBy).toEqual([{ column: 'day', dir: 'desc' }, { column: 'id', dir: 'asc' }]);
  });

  it('remembers the column types across sorts, so a re-sort does not probe again', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[3]], truncated: false };
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'day', type: 'DATE' }], rows: [[1, 'd'], [2, 'e'], [3, 'f']].slice(0, spec.limit), truncated: false };
    };
    const cache = new TableRowCache();
    await cache.get(query, { source: 't' }, null, 2);
    await cache.get(query, { source: 't' }, { column: 'day', dir: 'desc' }, 2);
    const probes = calls.filter((c) => !c.aggregates && c.limit === 1);
    expect(probes).toHaveLength(1);
    expect(calls.filter((c) => !c.aggregates).at(-1)!.orderBy).toEqual([{ column: 'day', dir: 'desc' }, { column: 'id', dir: 'asc' }]);
    // A reload (reset) probes again: the columns may have changed.
    cache.reset();
    await cache.get(query, { source: 't' }, null, 2);
    expect(calls.filter((c) => !c.aggregates && c.limit === 1)).toHaveLength(2);
  });

  it('grows a list batch by batch with the same rows in the same order (rows that tie on the sort included)', async () => {
    const { query } = source(1_000);
    const cache = new TableRowCache();
    const tied = { ...cfg, columns: ['payment_date', 'payment_id'], orderBy: [{ column: 'payment_date', dir: 'desc' as const }] };
    const first = await cache.get(query, tied, null, 50);
    const second = await cache.get(query, tied, null, 100);
    expect(second.rows.slice(0, 50)).toEqual(first.rows);
    expect(new Set(second.rows.map((r) => JSON.stringify(r))).size).toBe(100);
  });

  it('reset() makes the next call fetch again (the table reloaded)', async () => {
    const { query, rowCalls } = source(1_000);
    const cache = new TableRowCache();
    await cache.get(query, cfg, null, 10);
    cache.reset();
    await cache.get(query, cfg, null, 10);
    expect(rowCalls()).toHaveLength(2);
    expect(query.mock.calls.filter(([s]) => s.aggregates)).toHaveLength(2);
  });

  it('after trimming, the summary states the rows actually kept', () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => [`${'x'.repeat(190)} ${i}`, 'y'.repeat(150)]);
    const table = tableChatData({ widget: 'dbx-table', title: 'Big', columns: ['a', 'b'], rows, total: 9_999, hasMore: true, loaded: 50 });
    const { context, coverage } = chatContext([table], 'q', []);
    const kept = context[0]!.rows.length;
    expect(kept).toBe(coverage[0]!.included);
    expect(context[0]!.summary).toMatch(new RegExp(`^Rows 1–${kept.toLocaleString('en-US')} of 9,999 provided`));
    expect(context[0]!.summary).toMatch(/Trimmed to fit the request size\.\)$/);
    expect(context[0]!.summary).not.toMatch(/1–2,000/);
  });

  it('fetches at least the rows the list has loaded, up to the cap', () => {
    expect(chatRowCount(20, 12, 372)).toBe(372);
    expect(chatRowCount(20, 12, 3)).toBe(240);
    expect(chatRowCount(20, 12, 4_000)).toBe(CHAT_LIMITS.rowsPerWidget);
    const d = tableChatData({ widget: 'dbx-table', columns: ['a'], rows: [['a'], ['b']], total: 2, hasMore: false, loaded: 2 });
    expect(d.snapshot.summary).toBe('All 2 rows provided. The list on screen has loaded rows 1–2.');
  });

  it('chartLimitNote says when a chart may not show every category', () => {
    const bar = { source: 'invoices', type: 'bar' as const, x: 'customer', y: 'balance_due', agg: 'sum' as const, limit: 10 };
    // The second argument is the rows the query returned (it asks for limit + 1).
    expect(chartLimitNote(bar, 9)).toBeUndefined();
    expect(chartLimitNote(bar, 10)).toBeUndefined(); // exactly 10 categories: all shown
    expect(chartLimitNote(bar, 11)).toMatch(/^Shows only the top 10 by value; .*do not add up to the overall total\.$/);
    expect(chartLimitNote({ source: 'm', type: 'line', x: 'month', y: 'sales', limit: 24 }, 25)).toBe('Shows only the latest 24 month values; earlier ones are not shown.');
  });

  it('the picker fetches one option past the cap so it can say options were left out', async () => {
    const { query } = source(PICKER_MAX_OPTIONS + 1_000);
    const { options, truncated } = await loadPickerOptions(query, { source: 'customers', valueColumn: 'i' });
    expect(options).toHaveLength(PICKER_MAX_OPTIONS);
    expect(truncated).toBe(true);
    const exact = await loadPickerOptions(source(PICKER_MAX_OPTIONS).query, { source: 'customers', valueColumn: 'i' });
    expect(exact.truncated).toBe(false);
  });
});

describe('second review fixes', () => {
  it('keeps unsortable columns out of the tie-breakers even when the table lists its columns', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[1]], truncated: false };
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'attrs', type: 'MAP<STRING,STRING>' }, { name: 'v', type: 'VARIANT' }], rows: [[1, null, null]].slice(0, spec.limit), truncated: false };
    };
    await new TableRowCache().get(query, { source: 't', columns: ['id', 'attrs', 'v'] }, null, 5);
    // The rows query (not the one-row probe).
    const fetch = calls.find((c) => !c.aggregates && c.limit === 6)!;
    expect(fetch.orderBy).toEqual([{ column: 'id', dir: 'asc' }]);
  });

  it('retries a failed count on the next call', async () => {
    let fail = true;
    const query: QueryFn = async (spec) => {
      if (spec.aggregates) {
        if (fail) throw new Error('transient');
        return { columns: [{ name: 'n', type: 'LONG' }], rows: [[1_000]], truncated: false };
      }
      const offset = spec.offset ?? 0;
      const n = Math.max(0, Math.min(spec.limit ?? 1_000, 1_000 - offset));
      return { columns: [{ name: 'i', type: 'LONG' }], rows: Array.from({ length: n }, (_, k) => [offset + k]), truncated: false };
    };
    const cache = new TableRowCache();
    expect((await cache.get(query, cfg, null, 10)).total).toBeNull();
    fail = false;
    expect((await cache.get(query, cfg, null, 10)).total).toBe(1_000);
  });

  it('the picker groups by value and label, so repeated values are listed once', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      // Even if a source returns a value twice (e.g. two labels), it is listed once.
      return {
        columns: [{ name: 'customer_id', type: 'LONG' }, { name: 'customer_name', type: 'STRING' }, { name: 'dbx_picker_rows', type: 'LONG' }],
        rows: [[1, 'Acme', 40], [1, 'Acme Inc', 2], [2, 'Globex', 7]],
        truncated: false,
      };
    };
    const { options } = await loadPickerOptions(query, { source: 'invoices', valueColumn: 'customer_id', labelColumn: 'customer_name' });
    expect(calls[0]).toMatchObject({ select: ['customer_id', 'customer_name'], groupBy: ['customer_id', 'customer_name'], aggregates: [{ fn: 'count', as: 'dbx_picker_rows' }] });
    expect(options).toEqual([{ value: 1, label: 'Acme' }, { value: 2, label: 'Globex' }]);
  });
});

describe('third review fixes', () => {
  const base = { widget: 'dbx-invoice-list', title: 'Invoices', columns: ['Invoice'], total: 100, hasMore: true, loaded: 2 };
  const rows = Array.from({ length: 40 }, (_, i) => [`INV-${i}`]);

  it('does not send the rows in view separately when the provided rows hold them', () => {
    const d = tableChatData({ ...base, rows, inView: { first: 0, rows: [['INV-0'], ['INV-1']] } });
    expect(d.snapshot.summary).toMatch(/The list on screen has loaded rows 1–2; rows 1–2 are in view\./);
    const { context, widgets, coverage } = chatContext([d], 'q', []);
    expect(context.map((c) => c.title)).toEqual(['Invoices']);
    expect(widgets).toBe(1);
    expect(coverageNote(widgets, coverage).text).toBe('Answers use data from 1 widget on this page. Invoices: 40 of 100 rows.');
  });

  it('a failed fetch says so in the summary and the note, and offers a retry', () => {
    const d = fallbackChatData({ widget: 'dbx-table', title: 'Payments', summary: 'Rows 1–8 shown.', columns: ['a'], rows: [['x']] });
    expect(d.snapshot.summary).toBe('Rows 1–8 shown. Only the rows on screen were provided: loading more rows for the chat failed.');
    const { coverage, widgets } = chatContext([d], 'q', []);
    expect(coverageNote(widgets, coverage)).toEqual({ text: "Answers use data from 1 widget on this page. Payments: on-screen rows only (couldn't load more).", canFetchMore: true });
  });

  it('leaves column names the validator rejects out of the tie-breakers', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[1]], truncated: false };
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'Amount USD', type: 'DECIMAL' }, { name: 'due-date', type: 'DATE' }], rows: [[1, 2, 'd']].slice(0, spec.limit), truncated: false };
    };
    await new TableRowCache().get(query, { source: 't' }, null, 5);
    expect(calls.find((c) => !c.aggregates && c.limit === 6)!.orderBy).toEqual([{ column: 'id', dir: 'asc' }]);
  });
});

describe('fifth review fixes', () => {
  const big = (n: number) => Array.from({ length: n }, (_, i) => [`INV-${i}`, 'x'.repeat(190), 'y'.repeat(190)]);
  const table = (rows: Cell[][], first: number, extra: Partial<Parameters<typeof tableChatData>[0]> = {}) =>
    tableChatData({ widget: 'dbx-invoice-list', title: 'Invoices', columns: ['Invoice', 'A', 'B'], rows, total: 70_510, hasMore: true, loaded: first + 12, inView: { first, rows: rows.slice(first, first + 12) }, ...extra });

  it('sends the rows in view when trimming cuts the provided rows short of them', () => {
    const rows = big(2_000);
    const d = table(rows, 1_800); // rows 1,801–1,812
    const { context, coverage } = chatContext([d], 'q', []);
    const kept = context[0]!.rows.length;
    expect(kept).toBeLessThan(1_800);
    expect(context.map((c) => c.title)).toEqual(['Invoices', 'Invoices (in view)']);
    expect(context[1]!.rows).toEqual(rows.slice(1_800, 1_812));
    expect(context[0]!.summary).toContain('the rows 1,801–1,812 in view are listed separately as "Invoices (in view)".');
    expect(context[0]!.summary).toContain('(Trimmed to fit the request size.)');
    expect(coverage[0]).toMatchObject({ included: kept, trimmed: true });
  });

  it('sends the rows in view when the list has scrolled past the row cap', () => {
    const provided = Array.from({ length: CHAT_LIMITS.rowsPerWidget }, (_, i) => [`INV-${i}`]);
    const d = tableChatData({ widget: 'dbx-table', title: 'Invoices', columns: ['Invoice'], rows: provided, total: 70_510, hasMore: true, loaded: 4_000, inView: { first: 3_500, rows: [['INV-3500'], ['INV-3501']] } });
    const { context } = chatContext([d], 'q', []);
    expect(context.map((c) => c.title)).toEqual(['Invoices', 'Invoices (in view)']);
    expect(context[0]!.summary).toContain('The list on screen has loaded rows 1–4,000, not all of which were provided; the rows 3,501–3,502 in view are listed separately');
  });

  it('keeps describing the rows in view by range when trimming leaves them in the provided rows', () => {
    const d = table(big(2_000), 0);
    const { context } = chatContext([d], 'q', []);
    expect(context.map((c) => c.title)).toEqual(['Invoices']);
    expect(context[0]!.summary).toMatch(/The list on screen has loaded rows 1–12; rows 1–12 are in view\./);
  });

  it('in-view entries never push widgets out of the widget cap', () => {
    const rows = Array.from({ length: 3_000 }, (_, i) => [`INV-${i}`]);
    const beyond = (i: number) =>
      tableChatData({ widget: 'dbx-table', title: `T${i}`, columns: ['Invoice'], rows: rows.slice(0, 10), total: 3_000, hasMore: true, loaded: 30, inView: { first: 20, rows: rows.slice(20, 22) } });
    const all = Array.from({ length: CHAT_LIMITS.widgets }, (_, i) => beyond(i));
    const full = chatContext(all, 'q', []);
    expect(full.context.map((c) => c.title)).toEqual(all.map((_, i) => `T${i}`));
    expect(full.widgets).toBe(CHAT_LIMITS.widgets);
    expect(full.context[0]!.summary).toContain('rows 21–22 are in view.');
    expect(full.context[0]!.summary).not.toContain('listed separately');

    const room = chatContext(all.slice(0, CHAT_LIMITS.widgets - 1), 'q', []);
    expect(room.context).toHaveLength(CHAT_LIMITS.widgets);
    expect(room.context[1]!.title).toBe('T0 (in view)');
    expect(room.context[0]!.summary).toContain('listed separately');
    expect(room.context[2]!.summary).toContain('rows 21–22 are in view.');
  });

  /** Rows [id, map] where the map column can't be sorted, so the order can't be made total. */
  function unsortable(total: number, maxRows = Infinity) {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[total]], truncated: false };
      const offset = spec.offset ?? 0;
      let n = Math.max(0, Math.min(spec.limit ?? total, total - offset));
      const truncated = n > maxRows;
      n = Math.min(n, maxRows);
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'attrs', type: 'MAP<STRING,STRING>' }], rows: Array.from({ length: n }, (_, k) => [offset + k, null]), truncated };
    };
    return { query, fetches: () => calls.filter((c) => !c.aggregates && c.limit !== 1) };
  }

  it('fetches a table it cannot sort totally in appended chunks, past the server row limit', async () => {
    const { query, fetches } = unsortable(5_000, 300);
    const cache = new TableRowCache();
    const first = await cache.get(query, { source: 't' }, null, 50);
    expect(first.rows).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(fetches()).toEqual([{ source: 't', orderBy: [{ column: 'id', dir: 'asc' }], limit: 51, offset: 0 }]);
    // More rows extend what was fetched (never re-fetched from the top), and the server's row limit
    // (300 per query here) only means another chunk.
    const more = await cache.get(query, { source: 't' }, null, 1_200);
    expect(more.rows.map((r) => r[0])).toEqual(Array.from({ length: 1_200 }, (_, i) => i));
    expect(more).toMatchObject({ hasMore: true, total: 5_000 });
    expect(fetches().map((c) => c.offset)).toEqual([0, 51, 351, 651, 951]);
  });

  it('keeps rows that are genuinely identical across chunk edges, and the rows shown stay in place', async () => {
    // 600 identical rows (no key; a MAP column): every one of them counts.
    const query: QueryFn = async (spec) => {
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[600]], truncated: false };
      const n = Math.max(0, Math.min(spec.limit ?? 600, 600 - (spec.offset ?? 0)));
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'm', type: 'MAP<STRING,STRING>' }], rows: Array.from({ length: n }, () => [1, null]), truncated: false };
    };
    const cache = new TableRowCache();
    const first = await cache.get(query, { source: 't' }, null, 50);
    const all = await cache.get(query, { source: 't' }, null, 2_000);
    expect(all.rows).toHaveLength(600);
    expect(all.rows.slice(0, 50)).toEqual(first.rows);
    expect(all).toMatchObject({ total: 600, hasMore: false, approximate: true });
  });

  it('sends the rows in view, without citing positions, when they are not the provided rows at that position', () => {
    const provided = Array.from({ length: 40 }, (_, i) => [`INV-${i}`]);
    // The list loaded before a new client refetched the rows: what is in view no longer lines up.
    const d = tableChatData({ widget: 'dbx-table', title: 'Invoices', columns: ['Invoice'], rows: provided, total: 100, hasMore: true, loaded: 20, inView: { first: 0, rows: [['OLD-1'], ['OLD-2']] } });
    const { context } = chatContext([d], 'q', []);
    expect(context.map((c) => c.title)).toEqual(['Invoices', 'Invoices (in view)']);
    expect(context[0]!.summary).toContain('The list on screen has loaded 20 rows, which may not match the rows provided; the rows in view are listed separately as "Invoices (in view)".');
    expect(context[0]!.summary).not.toMatch(/rows 1–2 are in view/);
    expect(context[1]!.summary).not.toMatch(/rows 1–2/);
    // No room for the extra entry: the summary still makes no claim about positions.
    expect(d.summaryFor!(40, false)).toContain('The list on screen has loaded 20 rows, which may not match the rows provided.');
  });

  it('an aborted caller does not fail another caller waiting on the same column probe', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let probeSignal: AbortSignal | undefined;
    const query: QueryFn = async (spec, o) => {
      if (spec.limit === 1) {
        probeSignal = o?.signal;
        await gate;
      }
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[3]], truncated: false };
      return { columns: [{ name: 'id', type: 'LONG' }], rows: [[1], [2], [3]].slice(0, spec.limit), truncated: false };
    };
    const cache = new TableRowCache();
    const first = new AbortController();
    const a = cache.get(query, { source: 't' }, null, 2, first.signal);
    const b = cache.get(query, { source: 't' }, { column: 'id', dir: 'desc' }, 2);
    first.abort();
    await expect(a).rejects.toThrow();
    expect(probeSignal!.aborted).toBe(false); // still wanted by the other caller
    release();
    await expect(b).resolves.toMatchObject({ total: 3 });
  });

  it('cancels a shared probe and count once every caller has given up, and starts them again later', async () => {
    const signals: AbortSignal[] = [];
    let hang = true;
    const query: QueryFn = (spec, o) => {
      if (hang && (spec.limit === 1 || spec.aggregates)) {
        signals.push(o!.signal!);
        return new Promise(() => {});
      }
      if (spec.aggregates) return Promise.resolve({ columns: [{ name: 'n', type: 'LONG' }], rows: [[3]], truncated: false });
      return Promise.resolve({ columns: [{ name: 'id', type: 'LONG' }], rows: [[1], [2], [3]].slice(0, spec.limit), truncated: false });
    };
    const cache = new TableRowCache();
    const x = new AbortController();
    const y = new AbortController();
    const p1 = cache.get(query, { source: 't' }, null, 2, x.signal);
    const p2 = cache.get(query, { source: 't' }, { column: 'id', dir: 'asc' }, 2, y.signal);
    await Promise.resolve();
    x.abort();
    await expect(p1).rejects.toThrow();
    expect(signals.every((s) => !s.aborted)).toBe(true);
    y.abort();
    await expect(p2).rejects.toThrow();
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
    hang = false;
    await expect(cache.get(query, { source: 't' }, null, 2)).resolves.toMatchObject({ total: 3, rows: [[1], [2]] });
  });

  it('a source that ignores OFFSET still stops at the rows asked for', async () => {
    let rowQueries = 0;
    const query: QueryFn = async (spec) => {
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[9_999]], truncated: false };
      if (spec.limit !== 1) rowQueries++;
      return { columns: [{ name: 'id', type: 'LONG' }, { name: 'm', type: 'MAP<STRING,STRING>' }], rows: Array.from({ length: spec.limit ?? 1 }, () => [1, null]), truncated: false };
    };
    const got = await new TableRowCache().get(query, { source: 't' }, null, 1_200);
    expect(got.rows).toHaveLength(1_200);
    expect(rowQueries).toBe(3);
  });

  it('marks rows that span chunk edges over a loose order as approximate, and says so', async () => {
    const { query } = unsortable(5_000);
    const cache = new TableRowCache();
    expect((await cache.get(query, { source: 't' }, null, 50)).approximate).toBeUndefined(); // one chunk: exact
    const got = await cache.get(query, { source: 't' }, null, 600);
    expect(got.approximate).toBe(true);
    const d = tableChatData({ widget: 'dbx-table', title: 'T', columns: ['id'], rows: got.rows as Cell[][], total: got.total, hasMore: false, approximate: true, loaded: 50 });
    expect(d.snapshot.summary).toContain('so a few rows may be missing.');
    const { coverage, widgets } = chatContext([d], 'q', []);
    expect(coverageNote(widgets, coverage)).toEqual({ text: 'Answers use data from 1 widget on this page. T: 600 of 600 rows (a few may be missing).', canFetchMore: false });
  });

  it("a list's next batch runs between the chunks of a long chat fetch, not after all of them", async () => {
    const order: string[] = [];
    const { query: inner } = source(5_000);
    const query: QueryFn = async (spec, o) => {
      const r = await inner(spec, o);
      if (!spec.aggregates && spec.offset !== undefined) order.push(`${spec.offset}+${spec.limit}`);
      return r;
    };
    const cache = new TableRowCache();
    await cache.get(query, cfg, null, 50); // the list's first batch
    const chat = cache.get(query, cfg, null, 1_500); // three chunks
    const batch = cache.get(query, cfg, null, 100); // the list scrolls meanwhile
    await batch;
    expect(order.length).toBeLessThan(4); // done before the chat's last chunks
    await chat;
    expect(order).toEqual(['0+51', '51+500', '551+500', '1051+450']);
  });

  it('counts once per source and filters (not per sort), and retries a failed count once per call', async () => {
    const { query, calls } = source(5_000);
    const counts = () => calls.filter((c) => c.aggregates && !c.groupBy).length;
    const cache = new TableRowCache();
    await cache.get(query, cfg, null, 50);
    await cache.get(query, cfg, { column: 'i', dir: 'asc' }, 50);
    await cache.get(query, cfg, { column: 'i', dir: 'desc' }, 50);
    expect(counts()).toBe(1);
    cache.reset();
    await cache.get(query, cfg, null, 50);
    expect(counts()).toBe(2); // a reset (refresh) counts again

    const failing = source(5_000, { failCount: true });
    const c2 = new TableRowCache();
    const got = await c2.get(failing.query, cfg, null, 1_500); // three chunks, one count attempt
    expect(got.total).toBeNull();
    expect(failing.calls.filter((c) => c.aggregates && !c.groupBy)).toHaveLength(1);
    await c2.get(failing.query, cfg, null, 1_600);
    expect(failing.calls.filter((c) => c.aggregates && !c.groupBy)).toHaveLength(2); // retried by the next call
  });

  it('a table whose columns all sort is still fetched in chunks', async () => {
    const { query, rowCalls } = source(5_000);
    await new TableRowCache().get(query, cfg, null, 1_200);
    expect(rowCalls().map((c) => c.offset)).toEqual([0, 500, 1_000]);
  });

  it('uses only known sortable types as tie-breakers (GEOGRAPHY, GEOMETRY, INTERVAL and unknown types are left out)', async () => {
    const calls: QuerySpec[] = [];
    const query: QueryFn = async (spec) => {
      calls.push(spec);
      if (spec.aggregates) return { columns: [{ name: 'n', type: 'LONG' }], rows: [[1]], truncated: false };
      const columns = [
        ['id', 'BIGINT'], ['g', 'GEOGRAPHY(4326)'], ['shape', 'GEOMETRY'], ['span', 'INTERVAL DAY'], ['ts', 'TIMESTAMP_NTZ'],
        ['amt', 'DECIMAL(10,2)'], ['name', 'STRING'], ['day', 'DATE'], ['ok', 'BOOLEAN'], ['future', 'SOMETYPE'], ['code', 'CHAR(3)'],
      ].map(([name, type]) => ({ name: name!, type: type! }));
      return { columns, rows: [columns.map(() => null)].slice(0, spec.limit), truncated: false };
    };
    await new TableRowCache().get(query, { source: 't' }, null, 5);
    const fetch = calls.find((c) => !c.aggregates && c.limit === 6)!;
    expect(fetch.orderBy!.map((o) => o.column)).toEqual(['id', 'ts', 'amt', 'name', 'day', 'ok', 'code']);
    expect(fetch.offset).toBe(0);
  });
});

describe('seventh review fixes', () => {
  const res = (rows: [string, number][]) => ({ columns: [{ name: 'x', type: 'STRING' }, { name: 'dbx_value', type: 'DECIMAL' }], rows, truncated: false });

  it('a chart asks for one row beyond its limit and shows only the limit', () => {
    const bar = { source: 's', type: 'bar' as const, x: 'x', y: 'v', agg: 'sum' as const, limit: 3 };
    expect(chartSpec(bar).limit).toBe(4);
    const pts = chartPoints(res([['a', 4], ['b', 3], ['c', 2], ['d', 1]]), bar);
    expect(pts.map((p) => p.label)).toEqual(['a', 'b', 'c']);
    expect(chartLimitNote(bar, 4)).toMatch(/^Shows only the top 3 by value/);
    // Exactly the limit: every category is shown, so no note.
    expect(chartPoints(res([['a', 4], ['b', 3], ['c', 2]]), bar)).toHaveLength(3);
    expect(chartLimitNote(bar, 3)).toBeUndefined();
  });

  it('a latest-N line chart drops the oldest extra row, not the newest', () => {
    const line = { source: 's', type: 'line' as const, x: 'x', y: 'v', agg: 'sum' as const, limit: 2 };
    // Latest first from the query: 2026-03, 2026-02, then the extra 2026-01.
    const pts = chartPoints(res([['2026-03', 3], ['2026-02', 2], ['2026-01', 1]]), line);
    expect(pts.map((p) => p.label)).toEqual(['2026-02', '2026-03']);
  });
});

describe('restyle: chart labels', () => {
  it('x labels are cut to the space between them, so neighbours never overlap on a narrow chart', async () => {
    const { chartGeometry } = await import('../src/index.js');
    const points = Array.from({ length: 10 }, (_, i) => ({ label: `Tailspin Toys (Store ${i})`, value: 10 - i }));
    const narrow = chartGeometry(points, { type: 'bar', width: 320, height: 240 });
    const gap = narrow.xLabels.length > 1 ? narrow.xLabels[1]!.x - narrow.xLabels[0]!.x : Infinity;
    for (const l of narrow.xLabels) expect(l.label.length * 7).toBeLessThanOrEqual(gap);
    expect(narrow.xLabels[0]!.label.endsWith('…')).toBe(true);
    // Wide charts keep the usual 14 characters.
    const wide = chartGeometry(points, { type: 'bar', width: 1400, height: 240 });
    expect(wide.xLabels[0]!.label).toBe('Tailspin Toys…');
  });
});
