import { isIdentifier } from '@dbx-widgets/core';

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export type Auth = { kind: 'pat'; token: string } | { kind: 'oauth'; clientId: string; clientSecret: string };

export interface SourceConfig {
  /** Logical name used by components, e.g. "invoices". */
  name: string;
  /** catalog.schema.object (unquoted, for display/logging). */
  fqn: string;
  /** Backtick-quoted three-part name, safe to embed in SQL. */
  sqlName: string;
}

export interface ServerConfig {
  mode: 'databricks' | 'mock';
  /** Why mock mode was chosen, when it was chosen automatically. */
  mockReason?: string;
  host?: string;
  auth?: Auth;
  warehouseId?: string;
  /** Genie space whose SQL warehouse is used when warehouseId is not set (same setup as the invoice-chat app). */
  genieSpaceId?: string;
  catalog: string;
  schema: string;
  sources: Map<string, SourceConfig>;
  maxRows: number;
  queryTimeoutS: number;
  /** '*' = any origin; [] = same-origin only. */
  allowedOrigins: '*' | string[];
  exposeFqn: boolean;
  /** If non-empty, requests whose Host header is not listed are rejected (DNS-rebinding guard). */
  allowedHosts: string[];
  port: number;
  /** Chat about on-page data: only in databricks mode, through a Databricks-hosted model endpoint. */
  chat: { enabled: boolean; model: string; reason?: 'mock' | 'disabled' };
}

export const DEFAULTS = {
  catalog: 'dbx_demos',
  schema: 'invoices',
  maxRows: 1000,
  queryTimeoutS: 30,
  port: 8000,
  chatModel: 'databricks-claude-sonnet-5-5',
  /** logical source name → object name inside DBX_CATALOG.DBX_SCHEMA */
  sources: {
    invoices: 'v_invoice_detail',
    invoice_lines: 'invoice_lines',
    customers: 'customers',
    payments: 'payments',
    ar_aging: 'v_ar_aging',
    monthly_sales: 'v_monthly_sales',
  } as Record<string, string>,
};

type Env = Record<string, string | undefined>;

/** One part of a Unity Catalog name. Hyphens are allowed (quoted); backticks, dots, whitespace are not. */
const NAME_PART_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,254}$/;

function namePart(value: string, where: string): string {
  if (!NAME_PART_RE.test(value)) throw new ConfigError(`${where}: invalid name part '${value}'`);
  return value;
}

const quote = (part: string) => `\`${part}\``;

function resolveObject(alias: string, value: string, catalog: string, schema: string, where: string): SourceConfig {
  if (!isIdentifier(alias)) throw new ConfigError(`${where}: invalid source name '${alias}'`);
  const parts = value.trim().split('.');
  let full: [string, string, string];
  if (parts.length === 1) full = [catalog, schema, parts[0]!];
  else if (parts.length === 2) full = [catalog, parts[0]!, parts[1]!];
  else if (parts.length === 3) full = [parts[0]!, parts[1]!, parts[2]!];
  else throw new ConfigError(`${where}: '${value}' must be object, schema.object or catalog.schema.object`);
  full.forEach((p) => namePart(p, where));
  return { name: alias, fqn: full.join('.'), sqlName: full.map(quote).join('.') };
}

function bool(value: string | undefined, where: string, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new ConfigError(`${where}: expected true/false, got '${value}'`);
}

function int(value: string | undefined, where: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${where}: expected an integer ${min}-${max}, got '${value}'`);
  return n;
}

/** Add https:// when no scheme is given. Plain http is only accepted for localhost (credentials would travel in cleartext). */
export function normalizeHost(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const url = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConfigError(`DATABRICKS_HOST: '${raw}' is not a valid URL`);
  }
  if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new ConfigError('DATABRICKS_HOST must use https:// (http is only allowed for localhost)');
  }
  return url;
}

/**
 * Resolve server configuration from environment variables. Every variable is optional;
 * see docs/configuration.md for the full list and defaults.
 */
export function loadConfig(env: Env = process.env): ServerConfig {
  const val = (k: string) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };

  const catalog = namePart(val('DBX_CATALOG') ?? DEFAULTS.catalog, 'DBX_CATALOG');
  const schema = namePart(val('DBX_SCHEMA') ?? DEFAULTS.schema, 'DBX_SCHEMA');

  const sources = new Map<string, SourceConfig>();
  if (!bool(env.DBX_DISABLE_DEFAULT_SOURCES, 'DBX_DISABLE_DEFAULT_SOURCES', false)) {
    for (const [alias, obj] of Object.entries(DEFAULTS.sources)) {
      sources.set(alias, resolveObject(alias, obj, catalog, schema, `default source ${alias}`));
    }
  }
  // DBX_SOURCE_<NAME>=object | schema.object | catalog.schema.object  (overrides or adds one source)
  for (const [key, raw] of Object.entries(env)) {
    const m = /^DBX_SOURCE_(.+)$/.exec(key);
    if (!m || !raw?.trim()) continue;
    const alias = m[1]!.toLowerCase();
    sources.set(alias, resolveObject(alias, raw, catalog, schema, key));
  }
  // DBX_SOURCES=alias=object,alias2=catalog.schema.view
  for (const entry of (val('DBX_SOURCES') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    if (eq <= 0) throw new ConfigError(`DBX_SOURCES: entry '${entry}' must look like alias=object`);
    const alias = entry.slice(0, eq).trim();
    sources.set(alias, resolveObject(alias, entry.slice(eq + 1), catalog, schema, 'DBX_SOURCES'));
  }
  if (sources.size === 0) throw new ConfigError('No sources configured (DBX_DISABLE_DEFAULT_SOURCES is set and no DBX_SOURCE_* / DBX_SOURCES given)');

  const hostRaw = val('DATABRICKS_HOST');
  const host = hostRaw ? normalizeHost(hostRaw) : undefined;
  const token = val('DATABRICKS_TOKEN');
  const clientId = val('DATABRICKS_CLIENT_ID');
  const clientSecret = val('DATABRICKS_CLIENT_SECRET');
  const auth: Auth | undefined = token
    ? { kind: 'pat', token }
    : clientId && clientSecret
      ? { kind: 'oauth', clientId, clientSecret }
      : undefined;
  const warehouseId = val('DATABRICKS_WAREHOUSE_ID');
  const genieSpaceId = val('GENIE_SPACE_ID');
  if (genieSpaceId && !/^[A-Za-z0-9]{1,64}$/.test(genieSpaceId)) throw new ConfigError('GENIE_SPACE_ID must be 1-64 letters or digits');

  const missing = [
    !host && 'DATABRICKS_HOST',
    !auth && 'DATABRICKS_TOKEN or DATABRICKS_CLIENT_ID/DATABRICKS_CLIENT_SECRET',
    !warehouseId && !genieSpaceId && 'DATABRICKS_WAREHOUSE_ID or GENIE_SPACE_ID',
  ].filter((x): x is string => Boolean(x));

  const mockSetting = (val('DBX_MOCK') ?? 'auto').toLowerCase();
  let mode: ServerConfig['mode'];
  let mockReason: string | undefined;
  if (mockSetting === 'auto') {
    mode = missing.length ? 'mock' : 'databricks';
    if (missing.length) mockReason = `missing ${missing.join(', ')}`;
  } else if (bool(mockSetting, 'DBX_MOCK', false)) {
    mode = 'mock';
    mockReason = 'DBX_MOCK=true';
  } else {
    if (missing.length) throw new ConfigError(`DBX_MOCK=false but missing: ${missing.join(', ')}`);
    mode = 'databricks';
  }

  const originsRaw = val('DBX_ALLOWED_ORIGINS') ?? '';
  const allowedOrigins: ServerConfig['allowedOrigins'] =
    originsRaw === '*'
      ? '*'
      : originsRaw
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean);

  return {
    mode,
    ...(mockReason ? { mockReason } : {}),
    ...(host ? { host } : {}),
    ...(auth ? { auth } : {}),
    ...(warehouseId ? { warehouseId } : {}),
    ...(genieSpaceId ? { genieSpaceId } : {}),
    catalog,
    schema,
    sources,
    maxRows: int(env.DBX_MAX_ROWS, 'DBX_MAX_ROWS', DEFAULTS.maxRows, 1, 10_000),
    queryTimeoutS: int(env.DBX_QUERY_TIMEOUT_S, 'DBX_QUERY_TIMEOUT_S', DEFAULTS.queryTimeoutS, 5, 600),
    allowedOrigins,
    exposeFqn: bool(env.DBX_EXPOSE_FQN, 'DBX_EXPOSE_FQN', false),
    allowedHosts: (val('DBX_ALLOWED_HOSTS') ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    port: int(env.DATABRICKS_APP_PORT ?? env.PORT, 'PORT', DEFAULTS.port, 1, 65_535),
    chat: chatConfig(env, mode),
  };
}

function chatConfig(env: Env, mode: ServerConfig['mode']): ServerConfig['chat'] {
  const model = env.DBX_CHAT_MODEL?.trim() || DEFAULTS.chatModel;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(model)) throw new ConfigError('DBX_CHAT_MODEL must be a serving endpoint name (letters, digits, . _ -)');
  if (!bool(env.DBX_CHAT?.trim() || undefined, 'DBX_CHAT', true)) return { enabled: false, model, reason: 'disabled' };
  if (mode === 'mock') return { enabled: false, model, reason: 'mock' };
  return { enabled: true, model };
}

/** Safe-to-log summary: never includes secrets, the workspace host or the Genie space id. */
export function describeConfig(c: ServerConfig): string {
  const lines = [
    `mode: ${c.mode}${c.mockReason ? ` (${c.mockReason})` : ''}`,
    c.host ? 'workspace: configured' : undefined,
    c.auth ? `auth: ${c.auth.kind}` : undefined,
    c.warehouseId ? `warehouse: ${c.warehouseId}` : c.genieSpaceId ? 'warehouse: from Genie space' : undefined,
    `sources: ${[...c.sources.values()].map((s) => `${s.name}=${s.fqn}`).join(', ')}`,
    c.allowedHosts.length ? `allowed hosts: ${c.allowedHosts.join(', ')}` : undefined,
    `chat: ${c.chat.enabled ? c.chat.model : `off (${c.chat.reason})`}`,
    `maxRows: ${c.maxRows}, timeout: ${c.queryTimeoutS}s, origins: ${c.allowedOrigins === '*' ? '*' : c.allowedOrigins.join(',') || 'same-origin'}`,
  ];
  return lines.filter(Boolean).join('\n  ');
}
