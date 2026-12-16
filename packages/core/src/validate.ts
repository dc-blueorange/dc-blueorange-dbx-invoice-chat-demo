import { QueryValidationError } from './errors.js';
import {
  AGG_FNS,
  FILTER_OPS,
  type Aggregate,
  type AggFn,
  type Filter,
  type FilterOp,
  type OrderBy,
  type QuerySpec,
  type Scalar,
} from './types.js';

/** Plain SQL identifier: letters, digits, underscore; must not start with a digit. */
export const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_IDENTIFIER_LENGTH = 128;

export interface ValidationLimits {
  maxInList: number;
  maxColumns: number;
  maxFilters: number;
  maxLimit: number;
  maxOffset: number;
}

export const DEFAULT_LIMITS: ValidationLimits = {
  maxInList: 100,
  maxColumns: 100,
  maxFilters: 50,
  maxLimit: 100_000,
  maxOffset: 100_000,
};

const SPEC_KEYS = new Set(['source', 'select', 'aggregates', 'groupBy', 'filters', 'orderBy', 'limit', 'offset']);
const NO_VALUE_OPS = new Set<FilterOp>(['is_null', 'not_null']);

export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_IDENTIFIER_LENGTH && IDENTIFIER_RE.test(value);
}

function fail(message: string): never {
  throw new QueryValidationError(message);
}

function ident(value: unknown, where: string): string {
  if (!isIdentifier(value)) fail(`${where}: invalid identifier ${JSON.stringify(value)}`);
  return value;
}

function identList(value: unknown, where: string, max: number): string[] {
  if (!Array.isArray(value)) fail(`${where} must be an array`);
  if (value.length > max) fail(`${where} has more than ${max} entries`);
  return value.map((v, i) => ident(v, `${where}[${i}]`));
}

function isScalar(v: unknown): v is Scalar {
  return v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
}

function nonNullScalar(v: unknown, where: string): Exclude<Scalar, null> {
  if (v === null || v === undefined || !isScalar(v)) fail(`${where}: value must be a string, finite number or boolean`);
  if (typeof v === 'string' && v.length > 4096) fail(`${where}: value is too long`);
  return v;
}

function int(value: unknown, where: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(`${where} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validateFilter(raw: unknown, i: number, limits: ValidationLimits): Filter {
  const where = `filters[${i}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(`${where} must be an object`);
  const f = raw as Record<string, unknown>;
  const column = ident(f.column, `${where}.column`);
  if (!FILTER_OPS.includes(f.op as FilterOp)) fail(`${where}.op must be one of ${FILTER_OPS.join(', ')}`);
  const op = f.op as FilterOp;

  if (NO_VALUE_OPS.has(op)) {
    if (f.value !== undefined && f.value !== null) fail(`${where}: ${op} takes no value`);
    return { column, op };
  }
  if (op === 'in') {
    if (!Array.isArray(f.value) || f.value.length === 0) fail(`${where}: 'in' requires a non-empty array value`);
    if (f.value.length > limits.maxInList) fail(`${where}: 'in' list exceeds ${limits.maxInList} values`);
    return { column, op, value: f.value.map((v, j) => nonNullScalar(v, `${where}.value[${j}]`)) };
  }
  if (Array.isArray(f.value)) fail(`${where}: '${op}' requires a single value`);
  const value = nonNullScalar(f.value, `${where}.value`);
  if (op === 'like' && typeof value !== 'string') fail(`${where}: 'like' requires a string value`);
  return { column, op, value };
}

function validateAggregate(raw: unknown, i: number): Aggregate {
  const where = `aggregates[${i}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(`${where} must be an object`);
  const a = raw as Record<string, unknown>;
  if (!AGG_FNS.includes(a.fn as AggFn)) fail(`${where}.fn must be one of ${AGG_FNS.join(', ')}`);
  const fn = a.fn as AggFn;
  const as = ident(a.as, `${where}.as`);
  if (a.column === undefined || a.column === null) {
    if (fn !== 'count') fail(`${where}: '${fn}' requires a column`);
    return { fn, as };
  }
  return { fn, column: ident(a.column, `${where}.column`), as };
}

function validateOrderBy(raw: unknown, i: number): OrderBy {
  const where = `orderBy[${i}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(`${where} must be an object`);
  const o = raw as Record<string, unknown>;
  const column = ident(o.column, `${where}.column`);
  if (o.dir === undefined) return { column, dir: 'asc' };
  if (o.dir !== 'asc' && o.dir !== 'desc') fail(`${where}.dir must be 'asc' or 'desc'`);
  return { column, dir: o.dir };
}

/**
 * Validate untrusted input and return a normalized QuerySpec. Throws QueryValidationError.
 * This is the security boundary used by the server; clients call it too for early feedback.
 */
export function validateQuerySpec(input: unknown, limits: Partial<ValidationLimits> = {}): QuerySpec {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) fail('query must be an object');
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!SPEC_KEYS.has(key)) fail(`unknown query field '${key}'`);

  const spec: QuerySpec = { source: ident(raw.source, 'source') };
  if (raw.select !== undefined) spec.select = identList(raw.select, 'select', lim.maxColumns);
  if (raw.groupBy !== undefined) spec.groupBy = identList(raw.groupBy, 'groupBy', lim.maxColumns);
  if (raw.aggregates !== undefined) {
    if (!Array.isArray(raw.aggregates)) fail('aggregates must be an array');
    if (raw.aggregates.length > lim.maxColumns) fail(`aggregates has more than ${lim.maxColumns} entries`);
    spec.aggregates = raw.aggregates.map(validateAggregate);
  }
  if (raw.filters !== undefined) {
    if (!Array.isArray(raw.filters)) fail('filters must be an array');
    if (raw.filters.length > lim.maxFilters) fail(`filters has more than ${lim.maxFilters} entries`);
    spec.filters = raw.filters.map((f, i) => validateFilter(f, i, lim));
  }
  if (raw.orderBy !== undefined) {
    if (!Array.isArray(raw.orderBy)) fail('orderBy must be an array');
    if (raw.orderBy.length > lim.maxColumns) fail(`orderBy has more than ${lim.maxColumns} entries`);
    spec.orderBy = raw.orderBy.map(validateOrderBy);
  }
  if (raw.limit !== undefined) spec.limit = int(raw.limit, 'limit', 1, lim.maxLimit);
  if (raw.offset !== undefined) spec.offset = int(raw.offset, 'offset', 0, lim.maxOffset);

  const aggregates = spec.aggregates ?? [];
  const groupBy = spec.groupBy ?? [];
  if (groupBy.length > 0 && aggregates.length === 0) fail('groupBy requires at least one aggregate');

  if (aggregates.length > 0) {
    // Databricks identifiers are case-insensitive, so compare lower-cased names.
    const lc = (s: string) => s.toLowerCase();
    const grouped = new Set(groupBy.map(lc));
    for (const col of spec.select ?? []) {
      if (!grouped.has(lc(col))) fail(`select column '${col}' must appear in groupBy when aggregating`);
    }
    const aliases = aggregates.map((a) => lc(a.as));
    if (new Set(aliases).size !== aliases.length) fail('aggregate aliases must be unique (case-insensitive)');
    for (const a of aggregates) if (grouped.has(lc(a.as))) fail(`aggregate alias '${a.as}' collides with a groupBy column`);
    const outputs = new Set([...grouped, ...aliases]);
    for (const o of spec.orderBy ?? []) {
      if (!outputs.has(lc(o.column))) fail(`orderBy '${o.column}' must be a groupBy column or aggregate alias`);
    }
  }
  return spec;
}
