import { validateQuerySpec, type QuerySpec } from '@dbx-widgets/core';
import { describe, expect, it } from 'vitest';
import { buildSql, loadConfig } from '../src/index.js';

const source = loadConfig({}).sources.get('invoices')!;
const build = (spec: QuerySpec, maxRows = 1000) => buildSql(validateQuerySpec(spec), source, maxRows);

describe('buildSql', () => {
  it('selects everything with a truncation probe when no limit is given', () => {
    expect(build({ source: 'invoices' })).toEqual({
      sql: 'SELECT * FROM `dbx_demos`.`invoices`.`v_invoice_detail` LIMIT 1001',
      parameters: [],
      rowCap: 1000,
      detectTruncation: true,
    });
  });

  it('builds filters as named parameters with inferred types', () => {
    const q = build({
      source: 'invoices',
      select: ['invoice_id', 'total_amount'],
      filters: [
        { column: 'status', op: 'in', value: ['OPEN', 'PAST_DUE'] },
        { column: 'total_amount', op: '>=', value: 100.5 },
        { column: 'line_count', op: '<', value: 3 },
        { column: 'is_disputed', op: '=', value: false },
        { column: 'customer_name', op: 'like', value: 'A%' },
        { column: 'paid_at', op: 'is_null' },
        { column: 'due_date', op: 'not_null' },
      ],
      orderBy: [{ column: 'total_amount', dir: 'desc' }, { column: 'invoice_id' }],
      limit: 25,
      offset: 50,
    });
    expect(q.sql).toBe(
      'SELECT `invoice_id`, `total_amount` FROM `dbx_demos`.`invoices`.`v_invoice_detail` ' +
        'WHERE `status` IN (:p0, :p1) AND `total_amount` >= :p2 AND `line_count` < :p3 AND `is_disputed` = :p4 ' +
        'AND `customer_name` LIKE :p5 AND `paid_at` IS NULL AND `due_date` IS NOT NULL ' +
        'ORDER BY `total_amount` DESC, `invoice_id` ASC LIMIT 25 OFFSET 50',
    );
    expect(q.parameters).toEqual([
      { name: 'p0', value: 'OPEN', type: 'STRING' },
      { name: 'p1', value: 'PAST_DUE', type: 'STRING' },
      { name: 'p2', value: '100.5', type: 'DOUBLE' },
      { name: 'p3', value: '3', type: 'BIGINT' },
      { name: 'p4', value: 'false', type: 'BOOLEAN' },
      { name: 'p5', value: 'A%', type: 'STRING' },
    ]);
    expect(q).toMatchObject({ rowCap: 25, detectTruncation: false });
  });

  it('builds aggregates with GROUP BY', () => {
    const q = build({
      source: 'invoices',
      select: ['status'],
      groupBy: ['status'],
      aggregates: [
        { fn: 'sum', column: 'balance_due', as: 'balance' },
        { fn: 'count', as: 'n' },
        { fn: 'count_distinct', column: 'customer_id', as: 'customers' },
        { fn: 'avg', column: 'total_amount', as: 'avg_total' },
      ],
      orderBy: [{ column: 'balance', dir: 'desc' }],
      limit: 10,
    });
    expect(q.sql).toBe(
      'SELECT `status`, SUM(`balance_due`) AS `balance`, COUNT(*) AS `n`, COUNT(DISTINCT `customer_id`) AS `customers`, AVG(`total_amount`) AS `avg_total` ' +
        'FROM `dbx_demos`.`invoices`.`v_invoice_detail` GROUP BY `status` ORDER BY `balance` DESC LIMIT 10',
    );
  });

  it('clamps limits above the server cap and probes for truncation', () => {
    expect(build({ source: 'invoices', limit: 5000 }, 100)).toMatchObject({ rowCap: 100, detectTruncation: true });
    expect(build({ source: 'invoices', limit: 5000 }, 100).sql).toMatch(/LIMIT 101$/);
    expect(build({ source: 'invoices', limit: 100 }, 100)).toMatchObject({ rowCap: 100, detectTruncation: false });
  });

  describe('injection resistance', () => {
    const nasty = ["x'; DROP TABLE invoices; --", '`) OR 1=1 --', 'a\\\' OR \'1\'=\'1', '${jndi:ldap://x}', ':p9 OR 1=1'];

    it.each(nasty)('never interpolates the value %j into SQL', (value) => {
      const q = build({ source: 'invoices', filters: [{ column: 'status', op: '=', value }, { column: 'x', op: 'in', value: [value, 'b'] }] });
      expect(q.sql).not.toContain(value);
      expect(q.sql).toBe('SELECT * FROM `dbx_demos`.`invoices`.`v_invoice_detail` WHERE `status` = :p0 AND `x` IN (:p1, :p2) LIMIT 1001');
      expect(q.parameters.map((p) => p.value)).toEqual([value, value, 'b']);
    });

    it.each(['a`b', 'a; DROP', 'a--', 'a b', '(select 1)'])('rejects the identifier %j before and inside the builder', (column) => {
      expect(() => validateQuerySpec({ source: 'invoices', select: [column] })).toThrow();
      // Even if validation were bypassed, the builder refuses to quote it.
      expect(() => buildSql({ source: 'invoices', select: [column] }, source, 10)).toThrow(/refusing/);
      expect(() => buildSql({ source: 'invoices', orderBy: [{ column, dir: 'asc' }] }, source, 10)).toThrow(/refusing/);
    });

    it('refuses unknown operators and aggregate functions if validation is bypassed', () => {
      expect(() => buildSql({ source: 'invoices', filters: [{ column: 'a', op: 'OR 1=1 --' as never, value: 1 }] }, source, 10)).toThrow(/operator/);
      expect(() => buildSql({ source: 'invoices', aggregates: [{ fn: 'exec' as never, column: 'a', as: 'x' }] }, source, 10)).toThrow(/aggregate/);
    });
  });
});

describe('parameter types for large numbers', () => {
  it('uses DOUBLE for integers beyond the safe range', () => {
    const q = build({ source: 'invoices', filters: [{ column: 'a', op: '=', value: 1e21 }, { column: 'b', op: '=', value: 9007199254740991 }] });
    expect(q.parameters).toEqual([
      { name: 'p0', value: '1e+21', type: 'DOUBLE' },
      { name: 'p1', value: '9007199254740991', type: 'BIGINT' },
    ]);
  });
});
