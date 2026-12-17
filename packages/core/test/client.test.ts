import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, DbxError, getClient, resolveEndpoint } from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => {
  delete (globalThis as { DbxWidgets?: unknown }).DbxWidgets;
});

describe('resolveEndpoint', () => {
  it('defaults to /api/dbx', () => expect(resolveEndpoint()).toBe('/api/dbx'));
  it('uses the global config', () => {
    (globalThis as { DbxWidgets?: unknown }).DbxWidgets = { config: { endpoint: 'https://x.test/api/' } };
    expect(resolveEndpoint()).toBe('https://x.test/api');
  });
  it('prefers an explicit endpoint and strips trailing slashes', () => {
    (globalThis as { DbxWidgets?: unknown }).DbxWidgets = { config: { endpoint: '/global' } };
    expect(resolveEndpoint('/mine//')).toBe('/mine');
  });
});

describe('createClient', () => {
  it('posts the spec as JSON to /query', async () => {
    const fetch = vi.fn(async () => jsonResponse({ columns: [], rows: [], truncated: false }));
    const client = createClient({ endpoint: '/api/dbx', fetch, headers: { 'X-App': '1' } });
    const ac = new AbortController();
    await client.query({ source: 'invoices', limit: 5 }, { signal: ac.signal });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/dbx/query');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ source: 'invoices', limit: 5 });
    expect(init.signal).toBe(ac.signal);
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-App': '1' });
  });

  it('surfaces server error message, status and code', async () => {
    const client = createClient({ fetch: async () => jsonResponse({ error: 'Unknown source', code: 'UNKNOWN_SOURCE' }, 404) });
    const err = await client.query({ source: 'nope' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbxError);
    expect(err).toMatchObject({ message: 'Unknown source', status: 404, code: 'UNKNOWN_SOURCE' });
  });

  it('handles non-JSON error bodies', async () => {
    const client = createClient({ fetch: async () => new Response('boom', { status: 500 }) });
    await expect(client.health()).rejects.toMatchObject({ message: 'Request failed (500)', status: 500 });
  });

  it('wraps network errors but rethrows aborts untouched', async () => {
    const net = createClient({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
    await expect(net.sources()).rejects.toMatchObject({ name: 'DbxError', message: 'Network error: Failed to fetch' });

    const abortErr = new DOMException('aborted', 'AbortError');
    const aborted = createClient({ fetch: async () => { throw abortErr; } });
    await expect(aborted.sources()).rejects.toBe(abortErr);
  });

  it('getClient caches one client per endpoint', () => {
    expect(getClient('/a')).toBe(getClient('/a/'));
    expect(getClient('/a')).not.toBe(getClient('/b'));
  });
});
