import { describe, expect, it } from 'vitest';
import { QueryValidationError, validateQuerySpec } from '../src/index.js';

const bad = (spec: unknown) => expect(() => validateQuerySpec(spec)).toThrow(QueryValidationError);

describe('validateQuerySpec', () => {
  it('accepts a minimal spec', () => {
    expect(validateQuerySpec({ source: 'invoices' })).toEqual({ source: 'invoices' });
  });

  it('normalizes orderBy direction to asc', () => {
    expect(validateQuerySpec({ source: 's', orderBy: [{ column: 'a' }] }).orderBy).toEqual([{ column: 'a', dir: 'asc' }]);
  });

  it('accepts a full aggregate spec', () => {
    const spec = {
      source: 'invoices',
      select: ['status'],
      groupBy: ['status'],
      aggregates: [{ fn: 'sum', column: 'total_amount', as: 'total' }, { fn: 'count', as: 'n' }],
      filters: [
        { column: 'status', op: 'in', value: ['OPEN', 'PAST_DUE'] },
        { column: 'due_date', op: '<', value: '2026-01-01' },
        { column: 'customer_name', op: 'like', value: 'A%' },
        { column: 'paid_at', op: 'is_null' },
      ],
      orderBy: [{ column: 'total', dir: 'desc' }],
      limit: 10,
      offset: 0,
    };
    expect(validateQuerySpec(spec)).toEqual({ ...spec, filters: spec.filters });
  });

  it.each([
    ['non-object', 'invoices'],
    ['array', []],
    ['missing source', {}],
    ['injection in source', { source: 'invoices; DROP TABLE x' }],
    ['dotted source', { source: 'main.invoices' }],
    ['backtick identifier', { source: 's', select: ['a`b'] }],
    ['space in identifier', { source: 's', select: ['a b'] }],
    ['leading digit', { source: 's', select: ['1a'] }],
    ['too long identifier', { source: 's', select: ['a'.repeat(129)] }],
    ['select not array', { source: 's', select: 'a' }],
    ['unknown key', { source: 's', sql: 'select 1' }],
    ['unknown op', { source: 's', filters: [{ column: 'a', op: 'between', value: 1 }] }],
    ['raw sql op', { source: 's', filters: [{ column: 'a', op: '= 1 OR 1=1 --', value: 1 }] }],
    ['in non-array', { source: 's', filters: [{ column: 'a', op: 'in', value: 'x' }] }],
    ['in empty', { source: 's', filters: [{ column: 'a', op: 'in', value: [] }] }],
    ['in oversize', { source: 's', filters: [{ column: 'a', op: 'in', value: Array.from({ length: 101 }, (_, i) => i) }] }],
    ['in with null', { source: 's', filters: [{ column: 'a', op: 'in', value: [1, null] }] }],
    ['eq with array', { source: 's', filters: [{ column: 'a', op: '=', value: [1] }] }],
    ['eq missing value', { source: 's', filters: [{ column: 'a', op: '=' }] }],
    ['eq NaN', { source: 's', filters: [{ column: 'a', op: '=', value: Number.NaN }] }],
    ['eq object', { source: 's', filters: [{ column: 'a', op: '=', value: { x: 1 } }] }],
    ['like number', { source: 's', filters: [{ column: 'a', op: 'like', value: 5 }] }],
    ['is_null with value', { source: 's', filters: [{ column: 'a', op: 'is_null', value: 1 }] }],
    ['unknown agg', { source: 's', aggregates: [{ fn: 'median', column: 'a', as: 'm' }] }],
    ['sum without column', { source: 's', aggregates: [{ fn: 'sum', as: 'm' }] }],
    ['agg bad alias', { source: 's', aggregates: [{ fn: 'count', as: 'a b' }] }],
    ['duplicate alias', { source: 's', aggregates: [{ fn: 'count', as: 'n' }, { fn: 'count', as: 'n' }] }],
    ['alias collides with group', { source: 's', groupBy: ['n'], aggregates: [{ fn: 'count', as: 'n' }] }],
    ['groupBy without aggregates', { source: 's', groupBy: ['a'] }],
    ['select not in groupBy', { source: 's', select: ['b'], groupBy: ['a'], aggregates: [{ fn: 'count', as: 'n' }] }],
    ['orderBy not an output when aggregating', { source: 's', groupBy: ['a'], aggregates: [{ fn: 'count', as: 'n' }], orderBy: [{ column: 'b' }] }],
    ['bad dir', { source: 's', orderBy: [{ column: 'a', dir: 'up' }] }],
    ['limit zero', { source: 's', limit: 0 }],
    ['limit negative', { source: 's', limit: -1 }],
    ['limit fractional', { source: 's', limit: 1.5 }],
    ['limit string', { source: 's', limit: '10' }],
    ['offset negative', { source: 's', offset: -5 }],
  ])('rejects %s', (_name, spec) => bad(spec));

  it('honours custom limits', () => {
    expect(() => validateQuerySpec({ source: 's', filters: [{ column: 'a', op: 'in', value: [1, 2, 3] }] }, { maxInList: 2 })).toThrow(/exceeds 2/);
  });
});

describe('validateQuerySpec: case-insensitive names and caps', () => {
  it('treats identifiers case-insensitively like Databricks', () => {
    expect(() => validateQuerySpec({ source: 's', select: ['region'], groupBy: ['Region'], aggregates: [{ fn: 'count', as: 'n' }] })).not.toThrow();
    expect(() => validateQuerySpec({ source: 's', groupBy: ['g'], aggregates: [{ fn: 'count', as: 'Total' }, { fn: 'count', as: 'total' }] })).toThrow(/unique/);
    expect(() => validateQuerySpec({ source: 's', groupBy: ['region'], aggregates: [{ fn: 'count', as: 'Region' }] })).toThrow(/collides/);
    expect(() => validateQuerySpec({ source: 's', groupBy: ['g'], aggregates: [{ fn: 'count', as: 'N' }], orderBy: [{ column: 'n' }] })).not.toThrow();
  });

  it('caps offset at 100k by default', () => {
    expect(() => validateQuerySpec({ source: 's', offset: 100_001 })).toThrow(/offset/);
  });
});
