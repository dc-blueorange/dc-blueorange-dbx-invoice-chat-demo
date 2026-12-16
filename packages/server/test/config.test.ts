import { describe, expect, it } from 'vitest';
import { ConfigError, describeConfig, loadConfig, normalizeHost } from '../src/index.js';

const DBX = { DATABRICKS_HOST: 'adb-1.azuredatabricks.net', DATABRICKS_TOKEN: 'dapi-secret', DATABRICKS_WAREHOUSE_ID: 'wh1' };

describe('loadConfig', () => {
  it('applies defaults with no env and falls back to mock mode', () => {
    const c = loadConfig({});
    expect(c.mode).toBe('mock');
    expect(c.mockReason).toMatch(/DATABRICKS_HOST/);
    expect(c.catalog).toBe('main');
    expect(c.schema).toBe('invoices');
    expect(c.maxRows).toBe(1000);
    expect(c.queryTimeoutS).toBe(30);
    expect(c.port).toBe(8000);
    expect(c.allowedOrigins).toEqual([]);
    expect(c.exposeFqn).toBe(false);
    expect([...c.sources.keys()]).toEqual(['invoices', 'invoice_lines', 'customers', 'payments', 'ar_aging']);
    expect(c.sources.get('invoice_lines')).toEqual({
      name: 'invoice_lines',
      fqn: 'main.invoices.invoice_line_items',
      sqlName: '`main`.`invoices`.`invoice_line_items`',
    });
    expect(c.sources.get('ar_aging')!.fqn).toBe('main.invoices.v_ar_aging');
  });

  it('uses Databricks mode when host, auth and warehouse are all set; normalizes host', () => {
    const c = loadConfig(DBX);
    expect(c.mode).toBe('databricks');
    expect(c.host).toBe('https://adb-1.azuredatabricks.net');
    expect(c.auth).toEqual({ kind: 'pat', token: 'dapi-secret' });
    expect(c.warehouseId).toBe('wh1');
  });

  it('supports OAuth service-principal credentials', () => {
    const c = loadConfig({ DATABRICKS_HOST: 'https://h', DATABRICKS_CLIENT_ID: 'id', DATABRICKS_CLIENT_SECRET: 's', DATABRICKS_WAREHOUSE_ID: 'w' });
    expect(c.auth).toEqual({ kind: 'oauth', clientId: 'id', clientSecret: 's' });
    expect(c.mode).toBe('databricks');
  });

  it('auto mode stays mock when only the warehouse is missing', () => {
    const c = loadConfig({ DATABRICKS_HOST: 'h', DATABRICKS_TOKEN: 't' });
    expect(c.mode).toBe('mock');
    expect(c.mockReason).toBe('missing DATABRICKS_WAREHOUSE_ID');
  });

  it('DBX_MOCK=true forces mock; DBX_MOCK=false requires full Databricks config', () => {
    expect(loadConfig({ ...DBX, DBX_MOCK: 'true' }).mode).toBe('mock');
    expect(loadConfig({ ...DBX, DBX_MOCK: 'false' }).mode).toBe('databricks');
    expect(() => loadConfig({ DATABRICKS_HOST: 'h', DATABRICKS_TOKEN: 't', DBX_MOCK: 'false' })).toThrow(/missing: DATABRICKS_WAREHOUSE_ID/);
    expect(() => loadConfig({ DBX_MOCK: 'maybe' })).toThrow(ConfigError);
  });

  it('honours catalog/schema overrides for default sources', () => {
    const c = loadConfig({ DBX_CATALOG: 'finance-prod', DBX_SCHEMA: 'ar' });
    expect(c.sources.get('invoices')!.sqlName).toBe('`finance-prod`.`ar`.`invoices`');
  });

  it('DBX_SOURCE_<NAME> overrides or adds sources (1, 2 or 3 part names)', () => {
    const c = loadConfig({
      DBX_SOURCE_INVOICES: 'fact_invoice',
      DBX_SOURCE_CUSTOMERS: 'crm.dim_customer',
      DBX_SOURCE_REVENUE_BY_MONTH: 'gold.finance.v_revenue_monthly',
      DBX_SOURCE_EMPTY: '  ',
    });
    expect(c.sources.get('invoices')!.fqn).toBe('main.invoices.fact_invoice');
    expect(c.sources.get('customers')!.fqn).toBe('main.crm.dim_customer');
    expect(c.sources.get('revenue_by_month')!.fqn).toBe('gold.finance.v_revenue_monthly');
    expect(c.sources.has('empty')).toBe(false);
  });

  it('DBX_SOURCES adds aliases; DBX_DISABLE_DEFAULT_SOURCES removes defaults', () => {
    const c = loadConfig({ DBX_SOURCES: 'top=v_top, kpis = gold.fin.kpis', DBX_DISABLE_DEFAULT_SOURCES: 'true' });
    expect([...c.sources.keys()]).toEqual(['top', 'kpis']);
    expect(c.sources.get('kpis')!.fqn).toBe('gold.fin.kpis');
    expect(() => loadConfig({ DBX_DISABLE_DEFAULT_SOURCES: '1' })).toThrow(/No sources configured/);
  });

  it.each([
    [{ DBX_CATALOG: 'main`; DROP' }],
    [{ DBX_SCHEMA: 'a.b' }],
    [{ DBX_SCHEMA: 'has space' }],
    [{ DBX_SOURCE_INVOICES: 'a.b.c.d' }],
    [{ DBX_SOURCE_INVOICES: 'tbl`x' }],
    [{ 'DBX_SOURCE_BAD-NAME': 'tbl' }],
    [{ DBX_SOURCES: 'novalue' }],
    [{ DBX_SOURCES: '1bad=tbl' }],
    [{ DBX_MAX_ROWS: '0' }],
    [{ DBX_MAX_ROWS: 'lots' }],
    [{ DBX_QUERY_TIMEOUT_S: '2' }],
    [{ PORT: '70000' }],
    [{ DBX_EXPOSE_FQN: 'perhaps' }],
  ])('rejects invalid env %j', (env) => {
    expect(() => loadConfig(env as Record<string, string>)).toThrow(ConfigError);
  });

  it('parses limits, origins, port and exposure flags', () => {
    const c = loadConfig({ DBX_MAX_ROWS: '50', DBX_QUERY_TIMEOUT_S: '120', DBX_ALLOWED_ORIGINS: 'https://a.test/, https://b.test', DBX_EXPOSE_FQN: 'yes', DATABRICKS_APP_PORT: '8080', PORT: '3000' });
    expect(c).toMatchObject({ maxRows: 50, queryTimeoutS: 120, allowedOrigins: ['https://a.test', 'https://b.test'], exposeFqn: true, port: 8080 });
    expect(loadConfig({ DBX_ALLOWED_ORIGINS: '*' }).allowedOrigins).toBe('*');
    expect(loadConfig({ PORT: '3000' }).port).toBe(3000);
  });

  it('describeConfig never prints secrets', () => {
    const text = describeConfig(loadConfig({ ...DBX, DATABRICKS_CLIENT_SECRET: 'sp-secret' }));
    expect(text).not.toContain('dapi-secret');
    expect(text).not.toContain('sp-secret');
    expect(text).toContain('auth: pat');
  });

  it('normalizeHost', () => {
    expect(normalizeHost('x.net/')).toBe('https://x.net');
    expect(normalizeHost('http://localhost:1234')).toBe('http://localhost:1234');
  });
});

describe('loadConfig hardening', () => {
  it('rejects plain-http workspace hosts except localhost', () => {
    expect(() => loadConfig({ DATABRICKS_HOST: 'http://adb-1.azuredatabricks.net' })).toThrow(/https/);
    expect(loadConfig({ DATABRICKS_HOST: 'http://localhost:9999' }).host).toBe('http://localhost:9999');
    expect(() => loadConfig({ DATABRICKS_HOST: 'https://not a host' })).toThrow(ConfigError);
  });

  it('caps DBX_MAX_ROWS at 10000 and parses DBX_ALLOWED_HOSTS', () => {
    expect(() => loadConfig({ DBX_MAX_ROWS: '10001' })).toThrow(ConfigError);
    expect(loadConfig({}).allowedHosts).toEqual([]);
    expect(loadConfig({ DBX_ALLOWED_HOSTS: 'Widgets.Example.com, localhost:8000' }).allowedHosts).toEqual(['widgets.example.com', 'localhost:8000']);
  });
});
