import { rowsToObjects, sampleTables, type QueryResult, type QuerySpec } from '@dbx-widgets/core';
import { describe, expect, it } from 'vitest';
import { createMockExecutor, executeMock, likeMatch, loadConfig, MockQueryError, sampleFor } from '../src/index.js';

const table = {
  columns: [
    { name: 'name', type: 'STRING' },
    { name: 'grp', type: 'STRING' },
    { name: 'amt', type: 'DECIMAL' },
    { name: 'd', type: 'DATE' },
  ],
  rows: [
    ['a', 'x', 10, '2026-01-01'],
    ['b', 'x', 20, '2026-02-01'],
    ['c', 'y', null, '2026-03-01'],
    ['Ab', 'y', 5, null],
  ],
};
const run = (spec: Omit<QuerySpec, 'source'>) => executeMock({ source: 't', ...spec }, table);

describe('executeMock', () => {
  it('selects all or projected columns', () => {
    expect(run({}).rows).toHaveLength(4);
    expect(run({ select: ['amt', 'name'] })).toEqual({
      columns: [table.columns[2], table.columns[0]],
      rows: [[10, 'a'], [20, 'b'], [null, 'c'], [5, 'Ab']],
    });
  });

  it('filters with SQL semantics', () => {
    const names = (spec: Omit<QuerySpec, 'source'>) => run({ ...spec, select: ['name'] }).rows.map((r) => r[0]);
    expect(names({ filters: [{ column: 'amt', op: '>', value: 5 }] })).toEqual(['a', 'b']);
    expect(names({ filters: [{ column: 'amt', op: '!=', value: 10 }] })).toEqual(['b', 'Ab']); // NULL != 10 is not true
    expect(names({ filters: [{ column: 'amt', op: '>=', value: '10' }] })).toEqual(['a', 'b']);
    expect(names({ filters: [{ column: 'd', op: '<', value: '2026-02-15' }] })).toEqual(['a', 'b']);
    expect(names({ filters: [{ column: 'grp', op: 'in', value: ['y'] }] })).toEqual(['c', 'Ab']);
    expect(names({ filters: [{ column: 'name', op: 'like', value: 'A%' }] })).toEqual(['Ab']); // case-sensitive
    expect(names({ filters: [{ column: 'name', op: 'like', value: '_' }] })).toEqual(['a', 'b', 'c']);
    expect(names({ filters: [{ column: 'amt', op: 'is_null' }] })).toEqual(['c']);
    expect(names({ filters: [{ column: 'd', op: 'not_null' }, { column: 'grp', op: '=', value: 'x' }] })).toEqual(['a', 'b']);
  });

  it('orders with NULLS FIRST for ASC and NULLS LAST for DESC, including unselected columns', () => {
    expect(run({ select: ['name'], orderBy: [{ column: 'amt', dir: 'asc' }] }).rows.flat()).toEqual(['c', 'Ab', 'a', 'b']);
    expect(run({ select: ['name'], orderBy: [{ column: 'amt', dir: 'desc' }] }).rows.flat()).toEqual(['b', 'a', 'Ab', 'c']);
    expect(run({ select: ['name'], orderBy: [{ column: 'grp', dir: 'desc' }, { column: 'name', dir: 'asc' }] }).rows.flat()).toEqual(['Ab', 'c', 'a', 'b']);
  });

  it('aggregates with and without groups', () => {
    const grouped = run({
      select: ['grp'],
      groupBy: ['grp'],
      aggregates: [
        { fn: 'sum', column: 'amt', as: 's' },
        { fn: 'avg', column: 'amt', as: 'a' },
        { fn: 'count', as: 'n' },
        { fn: 'count', column: 'amt', as: 'nn' },
        { fn: 'count_distinct', column: 'grp', as: 'g' },
        { fn: 'min', column: 'd', as: 'first' },
        { fn: 'max', column: 'amt', as: 'mx' },
      ],
      orderBy: [{ column: 's', dir: 'desc' }],
    });
    expect(grouped.columns.map((c) => `${c.name}:${c.type}`)).toEqual(['grp:STRING', 's:DECIMAL', 'a:DOUBLE', 'n:LONG', 'nn:LONG', 'g:LONG', 'first:DATE', 'mx:DECIMAL']);
    expect(grouped.rows).toEqual([
      ['x', 30, 15, 2, 2, 1, '2026-01-01', 20],
      ['y', 5, 5, 2, 1, 1, '2026-03-01', 5],
    ]);
  });

  it('returns one row of NULL/0 for aggregates over no rows', () => {
    const r = run({ aggregates: [{ fn: 'sum', column: 'amt', as: 's' }, { fn: 'count', as: 'n' }], filters: [{ column: 'name', op: '=', value: 'zzz' }] });
    expect(r.rows).toEqual([[null, 0]]);
    expect(run({ groupBy: ['grp'], aggregates: [{ fn: 'count', as: 'n' }], filters: [{ column: 'name', op: '=', value: 'zzz' }] }).rows).toEqual([]);
  });

  it('applies offset and limit', () => {
    expect(run({ select: ['name'], limit: 2, offset: 1 }).rows.flat()).toEqual(['b', 'c']);
  });

  it('raises UNKNOWN_COLUMN for missing columns', () => {
    for (const spec of [{ select: ['nope'] }, { filters: [{ column: 'nope', op: 'is_null' as const }] }, { orderBy: [{ column: 'nope' }] }]) {
      expect(() => run(spec)).toThrow(MockQueryError);
    }
    expect(() => run({ groupBy: ['grp'], aggregates: [{ fn: 'count', as: 'n' }], orderBy: [{ column: 'amt' }] })).toThrow(/Unknown column/);
  });

  it('sampleFor resolves default sources or raises NO_SAMPLE_DATA', () => {
    expect(sampleFor('invoices')).toBe(sampleTables().invoices);
    expect(() => sampleFor('custom_view')).toThrow(expect.objectContaining({ code: 'NO_SAMPLE_DATA' }));
  });
});

describe('mock executor', () => {
  const config = loadConfig({ DBX_MAX_ROWS: '10' });
  const exec = createMockExecutor(config);
  const src = (name: string) => config.sources.get(name)!;

  it('caps rows and reports truncation', async () => {
    const all = await exec.execute({ source: 'invoices' }, src('invoices'));
    expect(all.rows).toHaveLength(10);
    expect(all.truncated).toBe(true);
    const some = await exec.execute({ source: 'invoices', limit: 5 }, src('invoices'));
    expect(some).toMatchObject({ truncated: false });
    expect(some.rows).toHaveLength(5);
  });

  it('answers realistic widget queries over the sample data', async () => {
    const res: QueryResult = await exec.execute(
      { source: 'invoices', select: ['status'], groupBy: ['status'], aggregates: [{ fn: 'sum', column: 'balance_due', as: 'bal' }], orderBy: [{ column: 'bal', dir: 'desc' }] },
      src('invoices'),
    );
    const byStatus = Object.fromEntries(rowsToObjects(res).map((r) => [r.status, r.bal]));
    expect(byStatus.Paid).toBe(0);
    expect(byStatus['Written Off']).toBe(0);
    expect(byStatus.Overdue as number).toBeGreaterThan(0);
    const overdue = await exec.execute({ source: 'invoices', aggregates: [{ fn: 'count', as: 'n' }], filters: [{ column: 'status', op: '=', value: 'Overdue' }] }, src('invoices'));
    expect(overdue.rows[0]![0] as number).toBeGreaterThan(0);
  });
});

describe('likeMatch (linear-time LIKE)', () => {
  it.each([
    ['Acme', 'A%', true],
    ['Acme', 'a%', false],
    ['Acme', '%cm%', true],
    ['Acme', 'A_me', true],
    ['Acme', 'A_e', false],
    ['', '%', true],
    ['', '_', false],
    ['50%', '50\\%', true],
    ['500', '50\\%', false],
    ['a_b', 'a\\_b', true],
    ['axb', 'a\\_b', false],
    ['abcabc', '%abc', true],
    ['aaab', '%a%b', true],
  ])('%j LIKE %j = %s', (value, pattern, expected) => {
    expect(likeMatch(value, pattern)).toBe(expected);
  });

  it('does not backtrack catastrophically on hostile patterns', () => {
    const value = 'a'.repeat(5000);
    const t0 = performance.now();
    expect(likeMatch(value, '%%%%%%%%%%%%%%%%%%%%a%a%a%a%a%a%a%a%\u0001')).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('hostile LIKE through the mock executor over sample data stays fast', () => {
    const t0 = performance.now();
    executeMock({ source: 'invoice_lines', filters: [{ column: 'description', op: 'like', value: `${'%'.repeat(2000)}\u0001` }] }, sampleFor('invoice_lines'));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('sampleFor ignores prototype keys', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(() => sampleFor(name)).toThrow(expect.objectContaining({ code: 'NO_SAMPLE_DATA' }));
    }
  });
});
