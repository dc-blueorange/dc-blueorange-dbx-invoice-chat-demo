/**
 * In-memory QuerySpec engine over the core sample data. Mirrors Databricks semantics closely enough
 * for demos and tests: NULL comparisons are false, ASC sorts NULLs first, DESC sorts NULLs last.
 */
import { isNumericType, sampleTables, type ColumnInfo, type QuerySpec, type Scalar, type SampleTable } from '@dbx-widgets/core';

export class MockQueryError extends Error {
  override readonly name = 'MockQueryError';
  constructor(
    message: string,
    readonly code: 'UNKNOWN_COLUMN' | 'NO_SAMPLE_DATA',
  ) {
    super(message);
  }
}

function toNum(v: Scalar): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** -1/0/1, or null if either side is NULL (SQL three-valued logic). */
function compare(a: Scalar, b: Scalar): number | null {
  if (a === null || b === null) return null;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null && (typeof a === 'number' || typeof b === 'number')) return na === nb ? 0 : na < nb ? -1 : 1;
  const sa = String(a);
  const sb = String(b);
  return sa === sb ? 0 : sa < sb ? -1 : 1;
}

type LikeToken = { kind: 'any' } | { kind: 'one' } | { kind: 'lit'; ch: string };

function likeTokens(pattern: string): LikeToken[] {
  const out: LikeToken[] = [];
  const chars = Array.from(pattern);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === '\\' && i + 1 < chars.length) out.push({ kind: 'lit', ch: chars[++i]! });
    else if (ch === '%') {
      if (out.at(-1)?.kind !== 'any') out.push({ kind: 'any' });
    } else if (ch === '_') out.push({ kind: 'one' });
    else out.push({ kind: 'lit', ch });
  }
  return out;
}

/**
 * SQL LIKE (case-sensitive, `\\` escapes) without regular expressions: a greedy matcher with a single
 * backtrack point, O(value × pattern) worst case, so hostile patterns cannot hang the event loop.
 */
export function likeMatch(value: string, pattern: string): boolean {
  const v = Array.from(value);
  const t = likeTokens(pattern);
  let vi = 0;
  let ti = 0;
  let starT = -1;
  let starV = 0;
  while (vi < v.length) {
    const tok = t[ti];
    if (tok && (tok.kind === 'one' || (tok.kind === 'lit' && tok.ch === v[vi]))) {
      vi++;
      ti++;
    } else if (tok?.kind === 'any') {
      starT = ti++;
      starV = vi;
    } else if (starT >= 0) {
      ti = starT + 1;
      vi = ++starV;
    } else {
      return false;
    }
  }
  while (t[ti]?.kind === 'any') ti++;
  return ti === t.length;
}

export interface MockResult {
  columns: ColumnInfo[];
  rows: Scalar[][];
}

export function executeMock(spec: QuerySpec, table: SampleTable): MockResult {
  const index = new Map(table.columns.map((c, i) => [c.name, i]));
  const col = (name: string): number => {
    const i = index.get(name);
    if (i === undefined) throw new MockQueryError(`Unknown column '${name}'`, 'UNKNOWN_COLUMN');
    return i;
  };

  // WHERE
  let rows = table.rows;
  for (const f of spec.filters ?? []) {
    const i = col(f.column);
    rows = rows.filter((row) => {
      const v = row[i] ?? null;
      switch (f.op) {
        case 'is_null':
          return v === null;
        case 'not_null':
          return v !== null;
        case 'in':
          return (f.value as Scalar[]).some((x) => compare(v, x) === 0);
        case 'like':
          return v !== null && likeMatch(String(v), String(f.value));
        default: {
          const c = compare(v, f.value as Scalar);
          if (c === null) return false;
          return { '=': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[f.op];
        }
      }
    });
  }

  // SELECT / GROUP BY
  let columns: ColumnInfo[];
  let out: Scalar[][];
  const aggregates = spec.aggregates ?? [];
  if (aggregates.length) {
    const groupIdx = (spec.groupBy ?? []).map(col);
    const aggIdx = aggregates.map((a) => (a.column ? col(a.column) : -1));
    const groups = new Map<string, Scalar[][]>();
    for (const row of rows) {
      const key = JSON.stringify(groupIdx.map((i) => row[i] ?? null));
      const g = groups.get(key);
      if (g) g.push(row);
      else groups.set(key, [row]);
    }
    // Aggregation without GROUP BY always yields exactly one row (SUM over nothing → NULL, COUNT → 0).
    if (groupIdx.length === 0 && groups.size === 0) groups.set('[]', []);
    out = [...groups.values()].map((g) => {
      const keyVals = groupIdx.map((i) => (g[0] ? (g[0][i] ?? null) : null));
      const aggVals = aggregates.map((a, k): Scalar => {
        const i = aggIdx[k]!;
        const vals = i < 0 ? g.map(() => 1 as Scalar) : g.map((r) => r[i] ?? null).filter((v): v is Exclude<Scalar, null> => v !== null);
        switch (a.fn) {
          case 'count':
            return vals.length;
          case 'count_distinct':
            return new Set(vals.map((v) => JSON.stringify(v))).size;
          case 'sum':
          case 'avg': {
            const nums = vals.map(toNum).filter((n): n is number => n !== null);
            if (!nums.length) return null;
            const sum = nums.reduce((s, n) => s + n, 0);
            return Math.round((a.fn === 'sum' ? sum : sum / nums.length) * 1e6) / 1e6;
          }
          case 'min':
          case 'max': {
            if (!vals.length) return null;
            return vals.reduce((m, v) => ((compare(v, m) ?? 0) * (a.fn === 'min' ? -1 : 1) > 0 ? v : m));
          }
        }
      });
      return [...keyVals, ...aggVals];
    });
    columns = [
      ...groupIdx.map((i) => table.columns[i]!),
      ...aggregates.map((a, k) => {
        const src = aggIdx[k]! >= 0 ? table.columns[aggIdx[k]!]! : undefined;
        const type =
          a.fn === 'count' || a.fn === 'count_distinct' ? 'LONG' : a.fn === 'avg' ? 'DOUBLE' : src && isNumericType(src.type) ? src.type : (src?.type ?? 'STRING');
        return { name: a.as, type };
      }),
    ];
  } else if (spec.select?.length) {
    const idx = spec.select.map(col);
    columns = idx.map((i) => table.columns[i]!);
    out = rows.map((row) => idx.map((i) => row[i] ?? null));
  } else {
    columns = table.columns;
    out = rows.map((row) => [...row]);
  }

  // ORDER BY: aggregate queries sort their output; plain queries sort source rows (so unselected columns work, as in SQL).
  if (spec.orderBy?.length) {
    if (aggregates.length) {
      const outIndex = new Map(columns.map((c, i) => [c.name, i]));
      out = sortRows(out, spec.orderBy.map((o) => {
        const i = outIndex.get(o.column);
        if (i === undefined) throw new MockQueryError(`Unknown column '${o.column}'`, 'UNKNOWN_COLUMN');
        return { i, desc: o.dir === 'desc' };
      }));
    } else {
      const order = spec.orderBy.map((o) => ({ i: col(o.column), desc: o.dir === 'desc' }));
      const sorted = sortRows(rows, order);
      const idx = spec.select?.length ? spec.select.map(col) : table.columns.map((_, i) => i);
      out = sorted.map((row) => idx.map((i) => row[i] ?? null));
    }
  }

  const offset = spec.offset ?? 0;
  out = out.slice(offset, spec.limit === undefined ? undefined : offset + spec.limit);
  return { columns, rows: out };
}

function sortRows(rows: Scalar[][], order: { i: number; desc: boolean }[]): Scalar[][] {
  return [...rows].sort((a, b) => {
    for (const { i, desc } of order) {
      const av = a[i] ?? null;
      const bv = b[i] ?? null;
      if (av === null && bv === null) continue;
      if (av === null) return desc ? 1 : -1;
      if (bv === null) return desc ? -1 : 1;
      const c = compare(av, bv) ?? 0;
      if (c !== 0) return desc ? -c : c;
    }
    return 0;
  });
}

/** Sample table for a logical source name, or a NO_SAMPLE_DATA error. */
export function sampleFor(source: string): SampleTable {
  const tables = sampleTables();
  const t = Object.hasOwn(tables, source) ? tables[source] : undefined;
  if (!t) throw new MockQueryError(`No sample data for source '${source}' in mock mode`, 'NO_SAMPLE_DATA');
  return t;
}
