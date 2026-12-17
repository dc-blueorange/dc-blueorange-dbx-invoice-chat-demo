/** A single cell value as returned by the proxy after type coercion. */
export type Scalar = string | number | boolean | null;

export const FILTER_OPS = ['=', '!=', '<', '<=', '>', '>=', 'in', 'like', 'is_null', 'not_null'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const AGG_FNS = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'] as const;
export type AggFn = (typeof AGG_FNS)[number];

export interface Filter {
  column: string;
  op: FilterOp;
  /** Scalar for comparison ops, array for `in`, omitted for `is_null` / `not_null`. */
  value?: Scalar | Scalar[];
}

export interface Aggregate {
  fn: AggFn;
  /** Required for every fn except `count` (omitted = COUNT(*)). */
  column?: string;
  /** Output column name. */
  as: string;
}

export interface OrderBy {
  column: string;
  dir?: 'asc' | 'desc';
}

/**
 * A structured, declarative query against a logical source. The proxy turns it into
 * parameterized SQL; clients never send raw SQL.
 */
export interface QuerySpec {
  /** Logical source name, resolved by the server's allow-list (env-configured). */
  source: string;
  select?: string[];
  aggregates?: Aggregate[];
  groupBy?: string[];
  filters?: Filter[];
  orderBy?: OrderBy[];
  limit?: number;
  offset?: number;
}

export interface ColumnInfo {
  name: string;
  /** Databricks type name, e.g. STRING, INT, LONG, DOUBLE, DECIMAL, DATE, TIMESTAMP, BOOLEAN. */
  type: string;
}

export interface QueryResult {
  columns: ColumnInfo[];
  rows: Scalar[][];
  /** True when the server cut the result at its row cap. */
  truncated: boolean;
}

export interface SourceInfo {
  name: string;
  fqn?: string;
}

export interface HealthInfo {
  ok: boolean;
  mode: 'databricks' | 'mock';
  sources: string[];
  /** Whether the chat endpoint can answer. Absent on servers without chat support. */
  chat?: { available: boolean; reason?: 'mock' | 'disabled' };
}
