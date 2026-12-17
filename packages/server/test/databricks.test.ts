import { describe, expect, it, vi } from 'vitest';
import { createDatabricksExecutor, DatabricksClient, DatabricksError, loadConfig, waitTimeout } from '../src/index.js';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fakeFetch(handlers: Handler[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    calls.push({ url: String(url), init, body });
    const h = handlers.shift();
    if (!h) throw new Error(`unexpected fetch ${String(url)}`);
    return h(String(url), init);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const MANIFEST = { schema: { columns: [{ name: 'customer_name', type_name: 'STRING' }, { name: 'balance', type_name: 'DECIMAL', type_text: 'DECIMAL(18,2)' }] } };

function client(handlers: Handler[], overrides: Partial<ConstructorParameters<typeof DatabricksClient>[0]> = {}) {
  const f = fakeFetch(handlers);
  let t = 0;
  const c = new DatabricksClient({
    host: 'https://ws.test',
    auth: { kind: 'pat', token: 'dapi-x' },
    warehouse: { id: 'wh1' },
    timeoutS: 30,
    fetch: f.fetch,
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    ...overrides,
  });
  return { c, calls: f.calls, advance: (ms: number) => (t += ms) };
}

describe('waitTimeout', () => {
  it('clamps to the API range 5–50s', () => {
    expect(waitTimeout(2)).toBe('5s');
    expect(waitTimeout(30)).toBe('30s');
    expect(waitTimeout(600)).toBe('50s');
  });
});

describe('Genie space warehouse lookup', () => {
  const SPACE = { warehouse: { genieSpaceId: 'sp1' } };
  const ok = () => json({ statement_id: 's', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [] } });

  it('resolves the warehouse from the space once and reuses it', async () => {
    const { c, calls } = client([() => json({ space_id: 'sp1', warehouse_id: 'wh-genie' }), ok, ok], SPACE);
    await c.execute('SELECT 1', [], { maxRows: 10 });
    await c.execute('SELECT 2', [], { maxRows: 10 });
    expect(calls.map((x) => x.url)).toEqual([
      'https://ws.test/api/2.0/genie/spaces/sp1',
      'https://ws.test/api/2.0/sql/statements',
      'https://ws.test/api/2.0/sql/statements',
    ]);
    expect((calls[1]!.body as { warehouse_id: string }).warehouse_id).toBe('wh-genie');
    expect((calls[2]!.body as { warehouse_id: string }).warehouse_id).toBe('wh-genie');
  });

  it('shares one in-flight lookup between concurrent callers', async () => {
    const { c, calls } = client([() => json({ warehouse_id: 'wh-genie' })], SPACE);
    expect(await Promise.all([c.warehouseId(), c.warehouseId(), c.warehouseId()])).toEqual(['wh-genie', 'wh-genie', 'wh-genie']);
    expect(calls).toHaveLength(1);
  });

  it('maps a 403 to a permission error and retries the lookup next time', async () => {
    const { c, calls } = client(
      [() => json({ error_code: 'PERMISSION_DENIED', message: 'no access to space' }, 403), () => json({ warehouse_id: 'wh-genie' })],
      SPACE,
    );
    await expect(c.warehouseId()).rejects.toMatchObject({ code: 'PERMISSION_DENIED', httpStatus: 403 });
    expect(await c.warehouseId()).toBe('wh-genie');
    expect(calls).toHaveLength(2);
  });

  it('fails clearly when the space has no warehouse', async () => {
    const { c } = client([() => json({ space_id: 'sp1' })], SPACE);
    await expect(c.warehouseId()).rejects.toMatchObject({ code: 'NO_WAREHOUSE' });
  });

  it('uses an OAuth token for the lookup and skips it when an id is configured', async () => {
    const { c, calls } = client(
      [() => json({ access_token: 'oauth-tok', expires_in: 3600 }), () => json({ warehouse_id: 'wh-genie' })],
      { ...SPACE, auth: { kind: 'oauth', clientId: 'id', clientSecret: 'sec' } },
    );
    expect(await c.warehouseId()).toBe('wh-genie');
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe('Bearer oauth-tok');
    const explicit = client([]);
    expect(await explicit.c.warehouseId()).toBe('wh1');
    expect(explicit.calls).toHaveLength(0);
  });

  it('executor.prepare resolves via the space without leaking ids', async () => {
    const { c } = client([() => json({ warehouse_id: 'wh-genie' })], SPACE);
    const exec = createDatabricksExecutor(loadConfig({ DATABRICKS_HOST: 'h', DATABRICKS_TOKEN: 't', GENIE_SPACE_ID: 'sp1' }), c);
    expect(await exec.prepare!()).toBe('warehouse resolved from Genie space');
  });
});

describe('DatabricksClient.execute', () => {
  it('submits a parameterized INLINE/JSON_ARRAY statement and returns rows', async () => {
    const { c, calls } = client([() => json({ statement_id: 's1', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [['Acme', '12.50']] } })]);
    const out = await c.execute('SELECT 1', [{ name: 'p0', value: 'x', type: 'STRING' }], { maxRows: 100 });
    expect(out).toEqual({ columns: [{ name: 'customer_name', type: 'STRING' }, { name: 'balance', type: 'DECIMAL' }], rows: [['Acme', '12.50']] });
    expect(calls[0]!.url).toBe('https://ws.test/api/2.0/sql/statements');
    expect(calls[0]!.body).toEqual({
      warehouse_id: 'wh1',
      statement: 'SELECT 1',
      parameters: [{ name: 'p0', value: 'x', type: 'STRING' }],
      wait_timeout: '30s',
      on_wait_timeout: 'CONTINUE',
      disposition: 'INLINE',
      format: 'JSON_ARRAY',
      row_limit: 101,
    });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer dapi-x');
  });

  it('polls while PENDING/RUNNING', async () => {
    const { c, calls } = client([
      () => json({ statement_id: 's1', status: { state: 'PENDING' } }),
      () => json({ statement_id: 's1', status: { state: 'RUNNING' } }),
      () => json({ statement_id: 's1', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [] } }),
    ]);
    const out = await c.execute('SELECT 1', [], { maxRows: 10 });
    expect(out.rows).toEqual([]);
    expect(calls.map((x) => x.url)).toEqual([
      'https://ws.test/api/2.0/sql/statements',
      'https://ws.test/api/2.0/sql/statements/s1',
      'https://ws.test/api/2.0/sql/statements/s1',
    ]);
  });

  it('cancels and times out after the overall deadline', async () => {
    const running = () => json({ statement_id: 's1', status: { state: 'RUNNING' } });
    const { c, calls } = client(Array.from({ length: 20 }, () => running), { timeoutS: 5 });
    const err = await c.execute('SELECT 1', [], { maxRows: 10 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DatabricksError);
    expect(err).toMatchObject({ code: 'TIMEOUT' });
    expect(calls.at(-1)!.url).toBe('https://ws.test/api/2.0/sql/statements/s1/cancel');
  });

  it('cancels the statement when the caller aborts', async () => {
    const ac = new AbortController();
    const { c, calls } = client([
      () => {
        ac.abort();
        return json({ statement_id: 's9', status: { state: 'RUNNING' } });
      },
      () => json({}),
    ]);
    await expect(c.execute('SELECT 1', [], { maxRows: 10, signal: ac.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(calls.at(-1)!.url).toBe('https://ws.test/api/2.0/sql/statements/s9/cancel');
  });

  it.each(['FAILED', 'CANCELED', 'CLOSED'])('maps terminal state %s to an error', async (state) => {
    const { c } = client([() => json({ statement_id: 's1', status: { state, error: state === 'FAILED' ? { error_code: 'BAD_REQUEST', message: '[UNRESOLVED_COLUMN] nope' } : undefined } })]);
    const err = (await c.execute('SELECT 1', [], { maxRows: 10 }).catch((e: unknown) => e)) as DatabricksError;
    expect(err).toBeInstanceOf(DatabricksError);
    expect(err.code).toBe(state === 'FAILED' ? 'BAD_REQUEST' : state);
  });

  it('follows next_chunk_internal_link until maxRows is exceeded', async () => {
    const { c, calls } = client([
      () => json({ statement_id: 's1', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [['a', '1'], ['b', '2']], next_chunk_internal_link: '/api/2.0/sql/statements/s1/result/chunks/1' } }),
      () => json({ data_array: [['c', '3'], ['d', '4']], next_chunk_internal_link: '/api/2.0/sql/statements/s1/result/chunks/2' }),
      () => json({ data_array: [['e', '5']] }),
    ]);
    const out = await c.execute('SELECT 1', [], { maxRows: 3 });
    expect(out.rows).toHaveLength(4);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toBe('https://ws.test/api/2.0/sql/statements/s1/result/chunks/1');
  });

  it('refuses to send the token to a non-API or absolute chunk link', async () => {
    const { c } = client([
      () => json({ statement_id: 's1', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [], next_chunk_internal_link: 'https://evil.test/steal' } }),
    ]);
    await expect(c.execute('SELECT 1', [], { maxRows: 10 })).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('maps HTTP errors with Databricks error codes', async () => {
    const { c } = client([() => json({ error_code: 'PERMISSION_DENIED', message: 'no' }, 403)]);
    await expect(c.execute('SELECT 1', [], { maxRows: 10 })).rejects.toMatchObject({ code: 'PERMISSION_DENIED', httpStatus: 403 });
    const { c: c2 } = client([() => new Response('gateway', { status: 502 })]);
    await expect(c2.execute('SELECT 1', [], { maxRows: 10 })).rejects.toMatchObject({ code: 'HTTP_502' });
  });

  describe('OAuth client credentials', () => {
    const oauth = { auth: { kind: 'oauth' as const, clientId: 'id', clientSecret: 'sec' } };
    const token = (t: string) => () => json({ access_token: t, expires_in: 3600 });
    const ok = () => json({ statement_id: 's', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [] } });

    it('fetches and caches a token', async () => {
      const { c, calls } = client([token('tok1'), ok, ok], oauth);
      await c.execute('SELECT 1', [], { maxRows: 1 });
      await c.execute('SELECT 1', [], { maxRows: 1 });
      expect(calls.map((x) => x.url)).toEqual(['https://ws.test/oidc/v1/token', 'https://ws.test/api/2.0/sql/statements', 'https://ws.test/api/2.0/sql/statements']);
      expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('id:sec').toString('base64')}`);
      expect(calls[0]!.body).toBe('grant_type=client_credentials&scope=all-apis');
      expect((calls[2]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok1');
    });

    it('refreshes the token once on 401', async () => {
      const { c, calls } = client([token('old'), () => json({ error_code: 'UNAUTHENTICATED' }, 401), token('new'), ok], oauth);
      await c.execute('SELECT 1', [], { maxRows: 1 });
      expect((calls[3]!.init.headers as Record<string, string>).Authorization).toBe('Bearer new');
    });

    it('gives up after a second 401', async () => {
      const unauthorized = () => json({ error_code: 'UNAUTHENTICATED' }, 401);
      const { c } = client([token('a'), unauthorized, token('b'), unauthorized], oauth);
      await expect(c.execute('SELECT 1', [], { maxRows: 1 })).rejects.toMatchObject({ httpStatus: 401 });
    });

    it('reports token endpoint failures', async () => {
      const { c } = client([() => new Response('nope', { status: 400 })], oauth);
      await expect(c.execute('SELECT 1', [], { maxRows: 1 })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    });
  });
});

describe('Databricks executor', () => {
  it('coerces string results and applies the truncation cap', async () => {
    const config = { ...loadConfig({ DATABRICKS_HOST: 'h', DATABRICKS_TOKEN: 't', DATABRICKS_WAREHOUSE_ID: 'w', DBX_MAX_ROWS: '2' }) };
    const { c, calls } = client([
      () => json({ statement_id: 's', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [['a', '1.50'], ['b', null], ['c', '3']] } }),
    ]);
    const exec = createDatabricksExecutor(config, c);
    const res = await exec.execute({ source: 'invoices' }, config.sources.get('invoices')!);
    expect(res).toEqual({ columns: MANIFEST.schema.columns.map((x) => ({ name: x.name, type: x.type_name })), rows: [['a', 1.5], ['b', null]], truncated: true });
    expect((calls[0]!.body as { statement: string }).statement).toBe('SELECT * FROM `dbx_demos`.`invoices`.`v_invoice_detail` LIMIT 3');
  });

  it('requires full config', () => {
    expect(() => createDatabricksExecutor(loadConfig({}))).toThrow(/requires/);
  });
});

describe('deadlines and disconnects', () => {
  it('never hands the caller signal to fetch; a disconnect during the POST still cancels the statement', async () => {
    const ac = new AbortController();
    const { c, calls } = client([
      () => {
        ac.abort(); // client goes away while the POST is in flight
        return json({ statement_id: 's7', status: { state: 'RUNNING' } });
      },
      () => json({}),
    ]);
    await expect(c.execute('SELECT 1', [], { maxRows: 10, signal: ac.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(calls[0]!.init.signal).not.toBe(ac.signal);
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls.map((x) => x.url)).toEqual(['https://ws.test/api/2.0/sql/statements', 'https://ws.test/api/2.0/sql/statements/s7/cancel']);
  });

  it('maps fetch timeouts and network failures', async () => {
    const { c } = client([() => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }]);
    await expect(c.execute('SELECT 1', [], { maxRows: 1 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    const { c: c2 } = client([() => { throw new TypeError('fetch failed'); }]);
    await expect(c2.execute('SELECT 1', [], { maxRows: 1 })).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('stops reading chunks when the caller disconnects', async () => {
    const ac = new AbortController();
    const { c, calls } = client([
      () => {
        ac.abort();
        return json({ statement_id: 's', status: { state: 'SUCCEEDED' }, manifest: MANIFEST, result: { data_array: [['a', '1']], next_chunk_internal_link: '/api/2.0/sql/statements/s/result/chunks/1' } });
      },
    ]);
    await expect(c.execute('SELECT 1', [], { maxRows: 10, signal: ac.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(calls).toHaveLength(1);
  });
});

describe('bearerToken / host (for the chat model)', () => {
  const oauth = { auth: { kind: 'oauth' as const, clientId: 'id', clientSecret: 'sec' } };
  const tokenRes = (t: string) => () => new Response(JSON.stringify({ access_token: t, expires_in: 3600 }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('returns the PAT, or a cached OAuth token that forceRefresh renews', async () => {
    const pat = new DatabricksClient({ host: 'https://ws.test', auth: { kind: 'pat', token: 'pat' }, warehouse: { id: 'wh' }, timeoutS: 10 });
    expect(pat.host).toBe('https://ws.test');
    await expect(pat.bearerToken()).resolves.toBe('pat');

    const responses = [tokenRes('t1'), tokenRes('t2')];
    const urls: string[] = [];
    const c = new DatabricksClient({
      host: 'https://ws.test',
      ...oauth,
      warehouse: { id: 'wh' },
      timeoutS: 10,
      fetch: (async (url: string) => (urls.push(url), responses.shift()!())) as unknown as typeof fetch,
    });
    await expect(c.bearerToken()).resolves.toBe('t1');
    await expect(c.bearerToken()).resolves.toBe('t1');
    await expect(c.bearerToken({ forceRefresh: true })).resolves.toBe('t2');
    expect(urls).toEqual(['https://ws.test/oidc/v1/token', 'https://ws.test/oidc/v1/token']);
  });
});
