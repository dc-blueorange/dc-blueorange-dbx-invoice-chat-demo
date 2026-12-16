import { coerceRows, type QueryResult, type QuerySpec } from '@dbx-widgets/core';
import type { ServerConfig, SourceConfig } from './config.js';
import { DatabricksClient } from './databricks.js';
import { executeMock, sampleFor } from './mock.js';
import { buildSql } from './sql.js';

/** Runs a validated QuerySpec against a resolved source. */
export interface Executor {
  readonly mode: ServerConfig['mode'];
  execute(spec: QuerySpec, source: SourceConfig, opts?: { signal?: AbortSignal }): Promise<QueryResult>;
  /** Optional warm-up (e.g. resolve the SQL warehouse); returns a short, secret-free status line. */
  prepare?(): Promise<string>;
}

/** Apply the server row cap: keep at most `cap` rows and flag whether more existed. */
function capRows<T>(rows: T[], cap: number, detect: boolean): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, cap), truncated: detect && rows.length > cap };
}

/** The Databricks client for a databricks-mode config (shared by the executor and the chat model). */
export function createDatabricksClient(config: ServerConfig): DatabricksClient {
  const warehouse = config.warehouseId ? { id: config.warehouseId } : config.genieSpaceId ? { genieSpaceId: config.genieSpaceId } : undefined;
  if (!config.host || !config.auth || !warehouse) throw new Error('Databricks executor requires host, auth and a warehouse (DATABRICKS_WAREHOUSE_ID or GENIE_SPACE_ID)');
  return new DatabricksClient({ host: config.host, auth: config.auth, warehouse, timeoutS: config.queryTimeoutS });
}

export function createDatabricksExecutor(config: ServerConfig, client?: DatabricksClient): Executor {
  const dbx = client ?? createDatabricksClient(config);
  const warehouse = config.warehouseId ? { id: config.warehouseId } : { genieSpaceId: config.genieSpaceId };
  return {
    mode: 'databricks',
    async prepare() {
      await dbx.warehouseId();
      return 'id' in warehouse ? 'warehouse ready' : 'warehouse resolved from Genie space';
    },
    async execute(spec, source, opts) {
      const built = buildSql(spec, source, config.maxRows);
      const res = await dbx.execute(built.sql, built.parameters, { maxRows: config.maxRows, signal: opts?.signal });
      const { rows, truncated } = capRows(res.rows, built.rowCap, built.detectTruncation);
      return { columns: res.columns, rows: coerceRows(res.columns, rows), truncated };
    },
  };
}

export function createMockExecutor(config: ServerConfig): Executor {
  return {
    mode: 'mock',
    async execute(spec, source) {
      const detect = spec.limit === undefined || spec.limit > config.maxRows;
      const effective: QuerySpec = { ...spec, limit: detect ? config.maxRows + 1 : spec.limit };
      const res = executeMock(effective, sampleFor(source.name));
      const cap = detect ? config.maxRows : (spec.limit as number);
      return { columns: res.columns, ...capRows(res.rows, cap, detect) };
    },
  };
}

export function createExecutor(config: ServerConfig): Executor {
  return config.mode === 'mock' ? createMockExecutor(config) : createDatabricksExecutor(config);
}
