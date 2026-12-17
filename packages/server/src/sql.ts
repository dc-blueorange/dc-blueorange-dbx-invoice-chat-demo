import { isIdentifier, type Aggregate, type Filter, type QuerySpec, type Scalar } from '@dbx-widgets/core';
import type { SourceConfig } from './config.js';

export interface StatementParameter {
  name: string;
  /** Always sent as a string; Databricks casts using `type`. */
  value: string;
  type: 'STRING' | 'BIGINT' | 'DOUBLE' | 'BOOLEAN';
}

export interface BuiltQuery {
  sql: string;
  parameters: StatementParameter[];
  /** Rows the caller should return at most. */
  rowCap: number;
  /** True when the query fetches one extra row to detect truncation at the server cap. */
  detectTruncation: boolean;
}

const COMPARISON_OPS = new Set(['=', '!=', '<', '<=', '>', '>=']);

/** Quote an already-validated identifier. Re-checks defensively: never embed an unchecked name. */
function q(name: string): string {
  if (!isIdentifier(name)) throw new Error(`refusing to quote invalid identifier: ${name}`);
  return `\`${name}\``;
}

function aggExpr(a: Aggregate): string {
  const target = a.column ? q(a.column) : '*';
  switch (a.fn) {
    case 'count':
      return `COUNT(${target})`;
    case 'count_distinct':
      return `COUNT(DISTINCT ${target})`;
    case 'sum':
    case 'avg':
    case 'min':
    case 'max':
      return `${a.fn.toUpperCase()}(${target})`;
    default:
      throw new Error(`refusing unsupported aggregate: ${String(a.fn)}`);
  }
}

/**
 * Build parameterized Databricks SQL from a *validated* QuerySpec.
 * Identifiers are validated + backtick-quoted; every value becomes a named parameter (:p0, :p1 …).
 */
export function buildSql(spec: QuerySpec, source: SourceConfig, maxRows: number): BuiltQuery {
  const parameters: StatementParameter[] = [];
  const param = (v: Exclude<Scalar, null>): string => {
    const name = `p${parameters.length}`;
    const type: StatementParameter['type'] =
      typeof v === 'boolean' ? 'BOOLEAN' : typeof v === 'number' ? (Number.isSafeInteger(v) ? 'BIGINT' : 'DOUBLE') : 'STRING';
    // Note: integers beyond 2^53 cannot be represented exactly in JSON numbers; send them as strings.
    parameters.push({ name, value: String(v), type });
    return `:${name}`;
  };

  const aggregates = spec.aggregates ?? [];
  const groupBy = spec.groupBy ?? [];
  let select: string;
  if (aggregates.length) {
    select = [...groupBy.map(q), ...aggregates.map((a) => `${aggExpr(a)} AS ${q(a.as)}`)].join(', ');
  } else if (spec.select?.length) {
    select = spec.select.map(q).join(', ');
  } else {
    select = '*';
  }

  const parts = [`SELECT ${select}`, `FROM ${source.sqlName}`];

  const where = (spec.filters ?? []).map((f: Filter) => {
    const col = q(f.column);
    switch (f.op) {
      case 'is_null':
        return `${col} IS NULL`;
      case 'not_null':
        return `${col} IS NOT NULL`;
      case 'in':
        return `${col} IN (${(f.value as Exclude<Scalar, null>[]).map(param).join(', ')})`;
      case 'like':
        return `${col} LIKE ${param(f.value as string)}`;
      default:
        if (!COMPARISON_OPS.has(f.op)) throw new Error(`refusing unsupported operator: ${String(f.op)}`);
        return `${col} ${f.op} ${param(f.value as Exclude<Scalar, null>)}`;
    }
  });
  if (where.length) parts.push(`WHERE ${where.join(' AND ')}`);
  if (groupBy.length) parts.push(`GROUP BY ${groupBy.map(q).join(', ')}`);
  if (spec.orderBy?.length) {
    parts.push(`ORDER BY ${spec.orderBy.map((o) => `${q(o.column)} ${o.dir === 'desc' ? 'DESC' : 'ASC'}`).join(', ')}`);
  }

  const requested = spec.limit;
  const detectTruncation = requested === undefined || requested > maxRows;
  const rowCap = detectTruncation ? maxRows : requested;
  // LIMIT/OFFSET are integers validated upstream; embedded as literals (Databricks requires constant expressions).
  parts.push(`LIMIT ${Math.trunc(detectTruncation ? maxRows + 1 : rowCap)}`);
  if (spec.offset) parts.push(`OFFSET ${Math.trunc(spec.offset)}`);

  return { sql: parts.join(' '), parameters, rowCap, detectTruncation };
}
