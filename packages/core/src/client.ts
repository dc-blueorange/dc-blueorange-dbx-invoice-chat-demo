import { DbxError } from './errors.js';
import type { ChatRequest, ChatResponse } from './chat.js';
import type { HealthInfo, QueryResult, QuerySpec, SourceInfo } from './types.js';

export const DEFAULT_ENDPOINT = '/api/dbx';

export interface DbxClientOptions {
  /** Base URL of the dbx-widgets proxy API, e.g. "/api/dbx" or "https://host/api/dbx". */
  endpoint?: string;
  /** Extra headers sent on every request (e.g. an app session header). Never put Databricks tokens here. */
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface DbxClient {
  readonly endpoint: string;
  query(spec: QuerySpec, opts?: RequestOptions): Promise<QueryResult>;
  sources(opts?: RequestOptions): Promise<SourceInfo[]>;
  health(opts?: RequestOptions): Promise<HealthInfo>;
  /** Ask about data already on the page. Optional so custom clients written before chat still type-check. */
  chat?(req: ChatRequest, opts?: RequestOptions): Promise<ChatResponse>;
}

interface GlobalConfig {
  DbxWidgets?: { config?: { endpoint?: string } };
}

/** explicit → window.DbxWidgets.config.endpoint → "/api/dbx" (trailing slash removed). */
export function resolveEndpoint(explicit?: string | null): string {
  const fromGlobal = (globalThis as GlobalConfig).DbxWidgets?.config?.endpoint;
  const endpoint = explicit?.trim() || fromGlobal?.trim() || DEFAULT_ENDPOINT;
  return endpoint.replace(/\/+$/, '');
}

async function readError(res: Response): Promise<DbxError> {
  let message = `Request failed (${res.status})`;
  let code: string | undefined;
  try {
    const body = (await res.json()) as { error?: unknown; code?: unknown };
    if (typeof body.error === 'string' && body.error) message = body.error;
    if (typeof body.code === 'string') code = body.code;
  } catch {
    /* non-JSON error body */
  }
  return new DbxError(message, res.status, code);
}

export function createClient(options: DbxClientOptions = {}): DbxClient {
  const endpoint = resolveEndpoint(options.endpoint);
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${endpoint}${path}`, {
        ...init,
        credentials: options.credentials ?? 'same-origin',
        headers: { Accept: 'application/json', ...options.headers, ...(init.headers as Record<string, string>) },
      });
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') throw err;
      throw new DbxError(`Network error: ${(err as Error).message ?? String(err)}`);
    }
    if (!res.ok) throw await readError(res);
    return (await res.json()) as T;
  }

  return {
    endpoint,
    query: (spec, opts) =>
      request<QueryResult>('/query', {
        method: 'POST',
        body: JSON.stringify(spec),
        headers: { 'Content-Type': 'application/json' },
        signal: opts?.signal,
      }),
    sources: (opts) => request<SourceInfo[]>('/sources', { method: 'GET', signal: opts?.signal }),
    health: (opts) => request<HealthInfo>('/health', { method: 'GET', signal: opts?.signal }),
    chat: (req, opts) =>
      request<ChatResponse>('/chat', {
        method: 'POST',
        body: JSON.stringify(req),
        headers: { 'Content-Type': 'application/json' },
        signal: opts?.signal,
      }),
  };
}

const clients = new Map<string, DbxClient>();

/** Shared client per endpoint, used by components that are not given an explicit client. */
export function getClient(endpoint?: string | null): DbxClient {
  const key = resolveEndpoint(endpoint);
  let client = clients.get(key);
  if (!client) {
    client = createClient({ endpoint: key });
    clients.set(key, client);
  }
  return client;
}
