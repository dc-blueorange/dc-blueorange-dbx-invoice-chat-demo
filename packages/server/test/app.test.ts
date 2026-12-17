import type { QueryResult } from '@dbx-widgets/core';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, DatabricksError, loadConfig, toApiError, type AppOptions, type Executor } from '../src/index.js';

let server: Server | undefined;

async function start(env: Record<string, string> = {}, extra: Partial<AppOptions> = {}): Promise<string> {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const app = createApp({ config: loadConfig(env), logger, ...extra });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('API routes (mock mode)', () => {
  it('GET /health reports mode and sources', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/dbx/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(await res.json()).toEqual({
      ok: true,
      mode: 'mock',
      sources: ['invoices', 'invoice_lines', 'customers', 'payments', 'ar_aging', 'monthly_sales'],
      chat: { available: false, reason: 'mock' },
    });
  });

  it('GET /sources hides fully-qualified names unless DBX_EXPOSE_FQN', async () => {
    let base = await start();
    expect((await (await fetch(`${base}/api/dbx/sources`)).json())[0]).toEqual({ name: 'invoices' });
    await new Promise<void>((r) => server!.close(() => r()));
    base = await start({ DBX_EXPOSE_FQN: 'true' });
    expect((await (await fetch(`${base}/api/dbx/sources`)).json())[0]).toEqual({ name: 'invoices', fqn: 'dbx_demos.invoices.v_invoice_detail' });
  });

  it('POST /query returns typed rows', async () => {
    const base = await start();
    const res = await post(`${base}/api/dbx/query`, { source: 'invoices', select: ['invoice_id', 'total_amount'], orderBy: [{ column: 'invoice_id' }], limit: 2 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as QueryResult;
    expect(body.columns).toEqual([{ name: 'invoice_id', type: 'LONG' }, { name: 'total_amount', type: 'DECIMAL' }]);
    expect(body.rows).toHaveLength(2);
    expect(body.rows[0]![0]).toBe(1);
    expect(typeof body.rows[0]![1]).toBe('number');
    expect(body.truncated).toBe(false);
  });

  it.each(['invoices', 'invoice_lines', 'customers', 'payments', 'ar_aging', 'monthly_sales'])('default source %s has sample rows in mock mode', async (source) => {
    const base = await start();
    const res = await post(`${base}/api/dbx/query`, { source, limit: 3 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as QueryResult).rows.length).toBeGreaterThan(0);
  });

  it('matches a numeric invoice id given as a string, and returns no rows for no match', async () => {
    const base = await start();
    const hit = (await (await post(`${base}/api/dbx/query`, { source: 'invoices', select: ['invoice_number'], filters: [{ column: 'invoice_id', op: '=', value: '3' }] })).json()) as QueryResult;
    expect(hit.rows).toEqual([['INV-000003']]);
    const none = await post(`${base}/api/dbx/query`, { source: 'invoices', filters: [{ column: 'status', op: '=', value: 'No Such Status' }] });
    expect(none.status).toBe(200);
    expect(((await none.json()) as QueryResult).rows).toEqual([]);
  });

  it.each([
    ['invalid spec', { source: 'invoices', select: ['a; drop'] }, 400, 'INVALID_QUERY'],
    ['raw sql field', { source: 'invoices', sql: 'select 1' }, 400, 'INVALID_QUERY'],
    ['unknown source', { source: 'secrets' }, 404, 'UNKNOWN_SOURCE'],
    ['unknown column', { source: 'invoices', select: ['nope'] }, 400, 'UNKNOWN_COLUMN'],
    ['malformed JSON', '{"source":', 400, 'INVALID_JSON'],
  ])('%s → %i', async (_name, body, status, code) => {
    const base = await start();
    const res = await post(`${base}/api/dbx/query`, body);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
  });

  it('rejects bodies over 32kb', async () => {
    const base = await start();
    const res = await post(`${base}/api/dbx/query`, { source: 'invoices', filters: [{ column: 'a', op: '=', value: 'x'.repeat(40_000) }] });
    expect(res.status).toBe(413);
  });

  it('configured sources without sample data return NO_SAMPLE_DATA in mock mode', async () => {
    const base = await start({ DBX_SOURCES: 'custom=gold.fin.v_custom' });
    const res = await post(`${base}/api/dbx/query`, { source: 'custom' });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'NO_SAMPLE_DATA' });
  });

  it('unknown API paths are JSON 404s', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/dbx/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('CORS', () => {
  it('sends no CORS headers by default and rejects cross-origin preflight', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/dbx/health`, { headers: { Origin: 'https://other.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    const pre = await fetch(`${base}/api/dbx/query`, { method: 'OPTIONS', headers: { Origin: 'https://other.test', 'Access-Control-Request-Method': 'POST' } });
    expect(pre.status).toBe(403);
  });

  it('allows listed origins only', async () => {
    const base = await start({ DBX_ALLOWED_ORIGINS: 'https://site.test' });
    const ok = await fetch(`${base}/api/dbx/query`, { method: 'OPTIONS', headers: { Origin: 'https://site.test', 'Access-Control-Request-Method': 'POST' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://site.test');
    expect(ok.headers.get('access-control-allow-headers')).toBe('Content-Type');
    expect(ok.headers.get('vary')).toMatch(/Origin/);
    const no = await fetch(`${base}/api/dbx/health`, { headers: { Origin: 'https://evil.test' } });
    expect(no.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('supports a wildcard', async () => {
    const base = await start({ DBX_ALLOWED_ORIGINS: '*' });
    const res = await fetch(`${base}/api/dbx/health`, { headers: { Origin: 'https://any.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});

describe('upstream failures', () => {
  const failing = (err: unknown): Executor => ({ mode: 'databricks', execute: async () => { throw err; } });

  it('returns a generic 502 and logs details server-side', async () => {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const secretDetail = 'internal host wh-123 table main.secret.x';
    const base = await start({}, { executor: failing(new DatabricksError(secretDetail, 'INTERNAL_ERROR')), logger });
    const res = await post(`${base}/api/dbx/query`, { source: 'invoices' });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain('wh-123');
    expect(JSON.parse(text)).toEqual({ error: 'The data query failed', code: 'UPSTREAM_ERROR' });
    expect(logger.error).toHaveBeenCalled();
  });

  it.each([
    [new DatabricksError('[UNRESOLVED_COLUMN.WITH_SUGGESTION] `x` cannot be resolved. Did you mean secret_col', 'BAD_REQUEST'), 400, 'UNKNOWN_COLUMN'],
    [new DatabricksError('[TABLE_OR_VIEW_NOT_FOUND] main.x.y', 'BAD_REQUEST'), 502, 'SOURCE_NOT_FOUND'],
    [new DatabricksError('denied', 'PERMISSION_DENIED', 403), 502, 'UPSTREAM_PERMISSION'],
    [new DatabricksError('OAuth token request failed (400)', 'AUTH_FAILED', 400), 502, 'UPSTREAM_PERMISSION'],
    [new DatabricksError('slow', 'TIMEOUT'), 504, 'TIMEOUT'],
    [new Error('kaboom'), 500, 'INTERNAL'],
  ])('maps %s', (err, status, code) => {
    const mapped = toApiError(err);
    expect(mapped).toMatchObject({ status, code });
    expect(mapped.message).not.toContain('secret_col');
  });
});

describe('static files', () => {
  it('serves configured static directories after the API', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'dbxw-'));
    writeFileSync(join(dir, 'index.html'), '<h1>demo</h1>');
    const base = await start({}, { staticDirs: [dir] });
    expect(await (await fetch(`${base}/`)).text()).toBe('<h1>demo</h1>');
    expect((await fetch(`${base}/api/dbx/health`)).status).toBe(200);
  });
});

describe('hardening', () => {
  it('rejects requests for hosts outside DBX_ALLOWED_HOSTS (DNS rebinding)', async () => {
    const base = await start({ DBX_ALLOWED_HOSTS: 'widgets.example.com' });
    const res = await fetch(`${base}/api/dbx/health`);
    expect(res.status).toBe(421);
    expect(await res.json()).toMatchObject({ code: 'HOST_NOT_ALLOWED' });
    await new Promise<void>((r) => server!.close(() => r()));
    const ok = await start({ DBX_ALLOWED_HOSTS: '127.0.0.1' });
    expect((await fetch(`${ok}/api/dbx/health`)).status).toBe(200);
  });

  it('rejects oversized offsets', async () => {
    const base = await start();
    const res = await post(`${base}/api/dbx/query`, { source: 'invoices', offset: 5_000_000 });
    expect(res.status).toBe(400);
  });

  it('maps aborts and body-parser client errors without 500s', () => {
    expect(toApiError(Object.assign(new Error('x'), { name: 'AbortError' }))).toMatchObject({ status: 499, code: 'CANCELLED' });
    expect(toApiError(Object.assign(new Error('x'), { type: 'charset.unsupported', status: 415 }))).toMatchObject({ status: 415, code: 'BAD_REQUEST' });
    expect(toApiError(Object.assign(new Error('x'), { type: 'encoding.unsupported', status: 415 }))).toMatchObject({ status: 415 });
    expect(toApiError(new DatabricksError('net', 'NETWORK'))).toMatchObject({ status: 502, code: 'UPSTREAM_ERROR' });
  });
});
