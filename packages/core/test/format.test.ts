import { describe, expect, it } from 'vitest';
import { bandScale, baseType, coerceRows, formatCompact, formatValue, humanize, isNumericType, linearScale, niceTicks, parseDate } from '../src/index.js';

describe('coerceRows', () => {
  it('converts Databricks JSON_ARRAY strings by column type', () => {
    const columns = [
      { name: 'i', type: 'INT' },
      { name: 'l', type: 'LONG' },
      { name: 'd', type: 'DECIMAL' },
      { name: 'dt', type: 'decimal(18,2)' },
      { name: 'f', type: 'DOUBLE' },
      { name: 'b', type: 'BOOLEAN' },
      { name: 's', type: 'STRING' },
      { name: 'date', type: 'DATE' },
      { name: 'ts', type: 'TIMESTAMP' },
      { name: 'arr', type: 'ARRAY' },
    ];
    const rows = [['1', '9007199254740', '12.50', '3.10', '1e3', 'true', '42', '2026-12-15', '2026-12-15T10:00:00Z', '[1,2]']];
    expect(coerceRows(columns, rows)).toEqual([[1, 9007199254740, 12.5, 3.1, 1000, true, '42', '2026-12-15', '2026-12-15T10:00:00Z', '[1,2]']]);
  });

  it('keeps nulls, leaves unparsable numerics as strings, and handles short rows', () => {
    const columns = [{ name: 'a', type: 'INT' }, { name: 'b', type: 'BOOLEAN' }, { name: 'c', type: 'STRING' }];
    expect(coerceRows(columns, [[null, 'false'], ['NaN-ish', 'maybe', 'x']])).toEqual([
      [null, false, null],
      ['NaN-ish', 'maybe', 'x'],
    ]);
    expect(coerceRows([{ name: 'a', type: 'INT' }], [['  ']])).toEqual([['  ']]);
  });

  it('passes through already-typed values', () => {
    expect(coerceRows([{ name: 'a', type: 'DOUBLE' }, { name: 'b', type: 'BOOLEAN' }], [[1.5, true]])).toEqual([[1.5, true]]);
  });

  it('baseType / isNumericType', () => {
    expect(baseType(' decimal(10, 2) ')).toBe('DECIMAL');
    expect(isNumericType('bigint')).toBe(true);
    expect(isNumericType('STRING')).toBe(false);
    expect(isNumericType(undefined)).toBe(false);
  });
});

describe('formatValue', () => {
  const opts = { locale: 'en-US' };
  it.each([
    [null, 'auto', '—'],
    ['', 'auto', '—'],
    [1234.567, 'auto', '1,234.57'],
    [true, 'auto', 'Yes'],
    [false, 'auto', 'No'],
    ['hello', 'auto', 'hello'],
    [1234.5, 'number', '1,234.5'],
    ['1234.5', 'number', '1,234.5'],
    [1234.5, 'integer', '1,235'],
    [1234.5, 'currency', '$1,234.50'],
    [0.256, 'percent', '25.6%'],
    ['abc', 'currency', 'abc'],
    ['2026-12-15', 'date', 'Dec 15, 2026'],
    ['not a date', 'date', 'not a date'],
    [42, 'text', '42'],
  ] as const)('formatValue(%j, %s) = %s', (value, fmt, expected) => {
    expect(formatValue(value, fmt, opts)).toBe(expected);
  });

  it('supports other currencies', () => {
    expect(formatValue(10, 'currency', { locale: 'en-US', currency: 'EUR' })).toBe('€10.00');
  });

  it('parseDate does not shift date-only values across timezones', () => {
    const d = parseDate('2026-01-01');
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(0);
    expect(d?.getDate()).toBe(1);
    expect(parseDate(true)).toBeNull();
  });

  it('formatCompact and humanize', () => {
    expect(formatCompact(1_250_000, { locale: 'en-US' })).toBe('1.3M');
    expect(formatCompact(1500, { locale: 'en-US', asCurrency: true })).toBe('$1.5K');
    expect(humanize('due_date')).toBe('Due date');
    expect(humanize('balanceDue')).toBe('Balance due');
  });
});

describe('scales', () => {
  it('niceTicks covers the domain with round steps and includes zero', () => {
    expect(niceTicks(0, 97)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-30, 70)).toEqual([-40, -20, 0, 20, 40, 60, 80]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
    expect(niceTicks(5, 5)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(niceTicks(Number.NaN, 1)).toEqual([0]);
  });

  it('linearScale maps domain to range and handles a flat domain', () => {
    const s = linearScale([0, 100], [200, 0]);
    expect(s(0)).toBe(200);
    expect(s(50)).toBe(100);
    expect(linearScale([5, 5], [0, 10])(5)).toBe(5);
  });

  it('bandScale spaces bands evenly', () => {
    const b = bandScale(4, [0, 400], 0.5);
    expect(b.step).toBe(100);
    expect(b.bandwidth).toBe(50);
    expect(b(0)).toBe(25);
    expect(b(3)).toBe(325);
    expect(bandScale(0, [0, 100]).step).toBe(0);
  });
});

describe('coerceRows precision', () => {
  it('keeps unsafe integers and long decimals as exact strings', () => {
    const cols = [{ name: 'a', type: 'BIGINT' }, { name: 'b', type: 'DECIMAL(38,18)' }, { name: 'c', type: 'DECIMAL(10,2)' }, { name: 'd', type: 'DOUBLE' }];
    expect(coerceRows(cols, [['9007199254740993', '12345678901234567.123456789012345678', '-0012.50', '12345678901234567890']])).toEqual([
      ['9007199254740993', '12345678901234567.123456789012345678', -12.5, 12345678901234567890],
    ]);
    expect(coerceRows([{ name: 'a', type: 'LONG' }], [['9007199254740991']])).toEqual([[9007199254740991]]);
  });
});
