import Anthropic from '@anthropic-ai/sdk';
import {
  ChatValidationError,
  conversationBytes,
  limitSnapshots,
  QueryValidationError,
  validateChatRequest,
  validateQuerySpec,
  type HealthInfo,
  type SourceInfo,
} from '@dbx-widgets/core';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ChatTimeoutError, ChatUpstreamError, type ChatModel } from './chat.js';
import type { ServerConfig } from './config.js';
import { DatabricksError } from './databricks.js';
import { createExecutor, type Executor } from './executor.js';
import { MockQueryError } from './mock.js';

export interface AppOptions {
  config: ServerConfig;
  /** Defaults to a mock or Databricks executor according to config.mode. */
  executor?: Executor;
  /** Directories served as static files at the site root (e.g. the elements bundle and demo page). */
  staticDirs?: string[];
  /** Mount path for the API. */
  basePath?: string;
  logger?: Pick<Console, 'error' | 'warn' | 'info'>;
  /**
   * Answers questions about data already on the page. It is deliberately separate from the
   * executor: the /chat route never receives the executor, so chat can never run a query.
   */
  chat?: ChatModel;
  /** Overall deadline for one /chat call (default 90s). */
  chatDeadlineMs?: number;
}

export const CHAT_DEADLINE_MS = 90_000;
export const CHAT_BODY_LIMIT = '520kb';

class ClientCancelled extends Error {
  override readonly name = 'AbortError';
}

interface ApiError {
  status: number;
  code: string;
  message: string;
}

/** Map an error to a client-safe response; details of upstream failures are logged, never returned. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ChatValidationError) return { status: 400, code: 'INVALID_CHAT_REQUEST', message: err.message };
  if (err instanceof ChatTimeoutError) return { status: 504, code: 'TIMEOUT', message: 'The chat model took too long' };
  if (err instanceof ClientCancelled || err instanceof Anthropic.APIUserAbortError) return { status: 499, code: 'CANCELLED', message: 'The request was cancelled' };
  if (err instanceof Anthropic.APIConnectionTimeoutError) return { status: 504, code: 'TIMEOUT', message: 'The chat model took too long' };
  if (err instanceof ChatUpstreamError) {
    if (err.code === 'UPSTREAM_PERMISSION') return { status: 502, code: 'UPSTREAM_PERMISSION', message: 'The server is not permitted to use the chat model' };
    if (err.code === 'CHAT_MODEL_NOT_FOUND') return { status: 502, code: 'CHAT_MODEL_NOT_FOUND', message: 'The configured chat model endpoint was not found' };
    if (err.code === 'RATE_LIMITED') return { status: 429, code: 'RATE_LIMITED', message: 'The chat model is busy; try again shortly' };
    return { status: 502, code: 'CHAT_UPSTREAM', message: 'The chat model could not be reached' };
  }
  if (err instanceof QueryValidationError) return { status: 400, code: 'INVALID_QUERY', message: err.message };
  if (err instanceof MockQueryError) {
    return err.code === 'UNKNOWN_COLUMN'
      ? { status: 400, code: 'UNKNOWN_COLUMN', message: err.message }
      : { status: 404, code: 'NO_SAMPLE_DATA', message: err.message };
  }
  if (err instanceof DatabricksError) {
    const text = `${err.code} ${err.message}`;
    if (/UNRESOLVED_COLUMN|UNRESOLVED_ATTRIBUTE/i.test(text)) return { status: 400, code: 'UNKNOWN_COLUMN', message: 'The query references a column that does not exist in this source' };
    if (/TABLE_OR_VIEW_NOT_FOUND|SCHEMA_NOT_FOUND|CATALOG_NOT_FOUND/i.test(text)) return { status: 502, code: 'SOURCE_NOT_FOUND', message: 'The configured table or view was not found in Databricks' };
    if (/PERMISSION_DENIED|INSUFFICIENT_PERMISSIONS|UNAUTHORIZED|AUTH_FAILED|HTTP_40[13]/i.test(text)) return { status: 502, code: 'UPSTREAM_PERMISSION', message: 'The server is not permitted to read this source' };
    if (err.code === 'TIMEOUT') return { status: 504, code: 'TIMEOUT', message: 'The query took too long' };
    if (err.code === 'CANCELLED') return { status: 499, code: 'CANCELLED', message: 'The query was cancelled' };
    return { status: 502, code: 'UPSTREAM_ERROR', message: 'The data query failed' };
  }
  if ((err as { name?: string })?.name === 'AbortError') return { status: 499, code: 'CANCELLED', message: 'The query was cancelled' };
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.too.large') return { status: 413, code: 'TOO_LARGE', message: 'Request body too large' };
  if (e?.type === 'entity.parse.failed') return { status: 400, code: 'INVALID_JSON', message: 'Request body is not valid JSON' };
  // Other body-parser client errors (unsupported charset/encoding, etc.)
  if (e?.type && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
    return { status: e.status === 415 ? 415 : 400, code: 'BAD_REQUEST', message: 'Malformed request body' };
  }
  return { status: 500, code: 'INTERNAL', message: 'Internal server error' };
}

function originAllowed(config: ServerConfig, origin: string): boolean {
  return config.allowedOrigins === '*' || config.allowedOrigins.includes(origin.replace(/\/+$/, ''));
}

export function createApp(opts: AppOptions): express.Express {
  const { config } = opts;
  const executor = opts.executor ?? createExecutor(config);
  const log = opts.logger ?? console;
  const base = opts.basePath ?? '/api/dbx';
  const app = express();
  app.disable('x-powered-by');

  // DNS-rebinding guard: when DBX_ALLOWED_HOSTS is set, only serve requests addressed to those hosts.
  if (config.allowedHosts.length) {
    const allowed = new Set(config.allowedHosts);
    app.use((req: Request, res: Response, next: NextFunction) => {
      const host = (req.headers.host ?? '').toLowerCase();
      const hostname = host.replace(/:\d+$/, '');
      if (allowed.has(host) || allowed.has(hostname)) return next();
      res.status(421).json({ error: 'Misdirected request', code: 'HOST_NOT_ALLOWED' });
    });
  }

  const api = express.Router();

  // CORS: only for explicitly allowed origins. Same-origin requests (no Origin header, or matching host) need nothing.
  api.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin) {
      res.vary('Origin');
      if (originAllowed(config, origin)) {
        res.setHeader('Access-Control-Allow-Origin', config.allowedOrigins === '*' ? '*' : origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && !originAllowed(config, origin) ? 403 : 204).end();
      return;
    }
    next();
  });
  // /chat sits after CORS but before the router-wide 32kb parser: page snapshots need a larger body.
  // It is built from the chat model only — never the executor — so it cannot run queries.
  api.post('/chat', express.json({ limit: CHAT_BODY_LIMIT, type: 'application/json' }), async (req, res) => {
    const request = validateChatRequest(req.body);
    if (!opts.chat) {
      res.status(503).json({ error: 'Chat is not available on this server', code: 'CHAT_UNAVAILABLE' });
      return;
    }
    request.context = limitSnapshots(request.context, conversationBytes(request.question, request.history));
    const closed = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) closed.abort();
    });
    const deadline = AbortSignal.timeout(opts.chatDeadlineMs ?? CHAT_DEADLINE_MS);
    try {
      res.json(await opts.chat.answer(request, { signal: AbortSignal.any([closed.signal, deadline]) }));
    } catch (err) {
      if (deadline.aborted && !closed.signal.aborted) throw new ChatTimeoutError('Chat deadline exceeded', { cause: err });
      if (closed.signal.aborted) throw new ClientCancelled('Client went away');
      throw err;
    }
  });

  api.use(express.json({ limit: '32kb', type: 'application/json' }));

  api.get('/health', (_req, res) => {
    const body: HealthInfo = {
      ok: true,
      mode: executor.mode,
      sources: [...config.sources.keys()],
      chat: opts.chat ? { available: true } : { available: false, ...(config.chat?.reason ? { reason: config.chat.reason } : {}) },
    };
    res.json(body);
  });

  api.get('/sources', (_req, res) => {
    const body: SourceInfo[] = [...config.sources.values()].map((s) => ({ name: s.name, ...(config.exposeFqn ? { fqn: s.fqn } : {}) }));
    res.json(body);
  });

  api.post('/query', async (req, res) => {
    const spec = validateQuerySpec(req.body, { maxLimit: 100_000 });
    const source = config.sources.get(spec.source);
    if (!source) {
      res.status(404).json({ error: `Unknown source '${spec.source}'`, code: 'UNKNOWN_SOURCE' });
      return;
    }
    // Abort upstream work if the browser goes away.
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    res.json(await executor.execute(spec, source, { signal: ac.signal }));
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
  });

  api.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const apiErr = toApiError(err);
    if (apiErr.code === 'TIMEOUT' && err instanceof ChatTimeoutError) log.warn(`[dbx-widgets] ${req.method} ${req.originalUrl}: chat deadline exceeded`);
    // Chat upstream errors wrap SDK errors whose text can quote the workspace host: log the code and status only.
    else if (err instanceof ChatUpstreamError) {
      const status = (err.cause as { status?: number } | undefined)?.status;
      log.error(`[dbx-widgets] ${req.method} ${req.originalUrl} failed: ${err.code}${status ? ` (HTTP ${status})` : ''}`);
    } else if (apiErr.status >= 500) log.error(`[dbx-widgets] ${req.method} ${req.originalUrl} failed:`, err);
    if (!res.headersSent) res.status(apiErr.status).json({ error: apiErr.message, code: apiErr.code });
  });

  app.use(base, api);
  for (const dir of opts.staticDirs ?? []) app.use(express.static(dir, { index: 'index.html', fallthrough: true }));
  return app;
}
