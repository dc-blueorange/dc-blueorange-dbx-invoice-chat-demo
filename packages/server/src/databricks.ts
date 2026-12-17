/**
 * Minimal Databricks SQL Statement Execution API client.
 * https://docs.databricks.com/api/workspace/statementexecution
 */
import type { ColumnInfo } from '@dbx-widgets/core';
import type { Auth } from './config.js';
import type { StatementParameter } from './sql.js';

export class DatabricksError extends Error {
  override readonly name = 'DatabricksError';
  constructor(
    message: string,
    /** Databricks error_code or a local code (TIMEOUT, HTTP_<status>, …). */
    readonly code: string,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

export interface DatabricksClientOptions {
  host: string;
  auth: Auth;
  /** Explicit SQL warehouse id, or a Genie space whose warehouse is looked up on first use. */
  warehouse: { id: string } | { genieSpaceId: string };
  /** Overall deadline for a statement, seconds. */
  timeoutS: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ExecuteOptions {
  /** Stop reading result chunks after this many rows. */
  maxRows: number;
  signal?: AbortSignal;
}

export interface StatementRows {
  columns: ColumnInfo[];
  /** Raw JSON_ARRAY rows (strings / nulls); coerce with coerceRows. */
  rows: unknown[][];
}

interface StatementResponse {
  statement_id?: string;
  status?: { state?: string; error?: { error_code?: string; message?: string } };
  manifest?: { schema?: { columns?: { name: string; type_name?: string; type_text?: string }[] } };
  result?: ResultChunk;
}

interface ResultChunk {
  data_array?: unknown[][];
  next_chunk_internal_link?: string;
}

const RUNNING = new Set(['PENDING', 'RUNNING']);

/** Deadline for the one-off Genie space lookup, independent of query timeouts. */
export const WAREHOUSE_LOOKUP_TIMEOUT_MS = 15_000;

/** The Statement API accepts wait_timeout of 0 or 5–50 seconds. */
export function waitTimeout(timeoutS: number): string {
  return `${Math.min(50, Math.max(5, Math.floor(timeoutS)))}s`;
}

export class DatabricksClient {
  private cachedToken: { token: string; exp: number } | null = null;
  private warehousePromise: Promise<string> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly opts: DatabricksClientOptions) {
    this.fetchImpl = opts.fetch ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /**
   * fetch with a hard deadline. The caller's AbortSignal is deliberately NOT passed to fetch: a client
   * disconnect is handled in execute() by cancelling the statement, so warehouse work is never orphaned.
   */
  private async send(url: string, init: RequestInit, deadline: number): Promise<Response> {
    const remaining = Math.max(1, Math.round(deadline - this.now()));
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(remaining) });
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new DatabricksError(`Query exceeded ${this.opts.timeoutS}s`, 'TIMEOUT');
      throw new DatabricksError(`Network error contacting Databricks: ${(err as Error).message ?? String(err)}`, 'NETWORK');
    }
  }

  private async token(deadline: number, forceRefresh = false): Promise<string> {
    const { auth, host } = this.opts;
    if (auth.kind === 'pat') return auth.token;
    if (!forceRefresh && this.cachedToken && this.now() < this.cachedToken.exp - 60_000) return this.cachedToken.token;
    const res = await this.send(
      `${host}/oidc/v1/token`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials&scope=all-apis',
      },
      deadline,
    );
    if (!res.ok) throw new DatabricksError(`OAuth token request failed (${res.status})`, 'AUTH_FAILED', res.status);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.cachedToken = { token: body.access_token, exp: this.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  /** Workspace URL (normalized). Only used to build fixed endpoint URLs on the same host. */
  get host(): string {
    return this.opts.host;
  }

  /**
   * A bearer token for this workspace (PAT, or a cached OAuth M2M token), for callers that talk to
   * other workspace endpoints with their own HTTP client (e.g. model serving via the Anthropic SDK).
   */
  async bearerToken(opts: { forceRefresh?: boolean; deadline?: number } = {}): Promise<string> {
    return this.token(opts.deadline ?? this.now() + 15_000, opts.forceRefresh ?? false);
  }

  /** Authenticated JSON request; on 401 with OAuth, refreshes the token once and retries. */
  private async api<T>(path: string, init: RequestInit, deadline: number, retried = false): Promise<T> {
    // Only ever call relative API paths on the configured host, so the bearer token cannot be sent elsewhere.
    if (!path.startsWith('/api/2.0/')) throw new DatabricksError(`Refusing non-API path: ${path}`, 'BAD_RESPONSE');
    const url = `${this.opts.host}${path}`;
    const res = await this.send(
      url,
      { ...init, headers: { Authorization: `Bearer ${await this.token(deadline, retried)}`, 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) } },
      deadline,
    );
    if (res.status === 401 && this.opts.auth.kind === 'oauth' && !retried) {
      this.cachedToken = null;
      return this.api<T>(path, init, deadline, true);
    }
    if (!res.ok) {
      let code = `HTTP_${res.status}`;
      let message = `Databricks API error ${res.status}`;
      try {
        const body = (await res.json()) as { error_code?: string; message?: string };
        if (body.error_code) code = body.error_code;
        if (body.message) message = body.message;
      } catch {
        /* ignore */
      }
      throw new DatabricksError(message, code, res.status);
    }
    return (await res.json()) as T;
  }

  /**
   * The SQL warehouse to run statements on. With a Genie space configured, the space's warehouse is fetched
   * once; concurrent callers share the in-flight request, and a failed lookup is retried on the next call.
   */
  warehouseId(): Promise<string> {
    const w = this.opts.warehouse;
    if ('id' in w) return Promise.resolve(w.id);
    if (!this.warehousePromise) {
      this.warehousePromise = this.api<{ warehouse_id?: string }>(
        `/api/2.0/genie/spaces/${encodeURIComponent(w.genieSpaceId)}`,
        {},
        this.now() + WAREHOUSE_LOOKUP_TIMEOUT_MS,
      ).then(
        (space) => {
          if (!space.warehouse_id) throw new DatabricksError('Genie space has no SQL warehouse', 'NO_WAREHOUSE');
          return space.warehouse_id;
        },
      );
      this.warehousePromise.catch(() => {
        this.warehousePromise = null;
      });
    }
    return this.warehousePromise;
  }

  /** Best-effort cancel with its own short deadline (it often runs after the query deadline has passed). */
  private async cancel(statementId: string): Promise<void> {
    try {
      await this.api(`/api/2.0/sql/statements/${encodeURIComponent(statementId)}/cancel`, { method: 'POST' }, this.now() + 5000);
    } catch {
      /* best effort */
    }
  }

  async execute(sql: string, parameters: StatementParameter[], opts: ExecuteOptions): Promise<StatementRows> {
    const warehouseId = await this.warehouseId();
    const deadline = this.now() + this.opts.timeoutS * 1000;
    const cancelled = () => new DatabricksError('Query cancelled', 'CANCELLED');
    if (opts.signal?.aborted) throw cancelled();
    let resp = await this.api<StatementResponse>(
      '/api/2.0/sql/statements',
      {
        method: 'POST',
        body: JSON.stringify({
          warehouse_id: warehouseId,
          statement: sql,
          parameters,
          wait_timeout: waitTimeout(this.opts.timeoutS),
          on_wait_timeout: 'CONTINUE',
          disposition: 'INLINE',
          format: 'JSON_ARRAY',
          row_limit: opts.maxRows + 1,
        }),
      },
      deadline,
    );

    let delay = 500;
    while (RUNNING.has(resp.status?.state ?? '')) {
      const id = resp.statement_id;
      if (!id) throw new DatabricksError('Statement response missing statement_id', 'BAD_RESPONSE');
      if (opts.signal?.aborted || this.now() >= deadline) {
        await this.cancel(id);
        if (opts.signal?.aborted) throw cancelled();
        throw new DatabricksError(`Query exceeded ${this.opts.timeoutS}s`, 'TIMEOUT');
      }
      await this.sleep(Math.min(delay, Math.max(0, deadline - this.now())));
      delay = Math.min(delay * 1.5, 2000);
      resp = await this.api<StatementResponse>(`/api/2.0/sql/statements/${encodeURIComponent(id)}`, {}, deadline);
    }

    const state = resp.status?.state;
    if (state !== 'SUCCEEDED') {
      const err = resp.status?.error;
      throw new DatabricksError(err?.message ?? `Statement ${state ?? 'UNKNOWN'}`, err?.error_code ?? state ?? 'UNKNOWN');
    }

    const columns: ColumnInfo[] = (resp.manifest?.schema?.columns ?? []).map((c) => ({
      name: c.name,
      type: c.type_name ?? c.type_text ?? 'STRING',
    }));
    const rows: unknown[][] = [...(resp.result?.data_array ?? [])];
    let next = resp.result?.next_chunk_internal_link;
    while (next && rows.length <= opts.maxRows) {
      if (opts.signal?.aborted) throw cancelled();
      const chunk = await this.api<ResultChunk>(next, {}, deadline);
      rows.push(...(chunk.data_array ?? []));
      next = chunk.next_chunk_internal_link;
    }
    return { columns, rows };
  }
}
