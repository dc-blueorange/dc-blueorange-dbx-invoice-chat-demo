import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { ConfigError, describeConfig, loadConfig } from './config.js';
import { EnvFileError, readEnvFile } from './envfile.js';
import { createDatabricksChatModel } from './chat.js';
import { createDatabricksClient, createDatabricksExecutor, createMockExecutor } from './executor.js';

let envFileNote: string | undefined;
let config;
try {
  // DBX_ENV_FILE: load an existing app's .env (e.g. invoice-chat/.env). Exported variables still win.
  if (process.env.DBX_ENV_FILE) {
    const r = await readEnvFile(process.env.DBX_ENV_FILE);
    envFileNote = `env file: ${r.path} (${r.loaded} variables)`;
  }
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError || err instanceof EnvFileError) {
    console.error(`[dbx-widgets] configuration error: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

/**
 * Static files served next to the API:
 *  - DBX_STATIC_DIR (comma-separated) if set;
 *  - ./public next to the bundled server (Databricks App build);
 *  - in the repo: examples/html and the elements bundle (packages/elements/dist).
 */
function staticDirs(): string[] {
  const fromEnv = process.env.DBX_STATIC_DIR?.split(',').map((d) => resolve(d.trim())).filter(Boolean);
  if (fromEnv?.length) return fromEnv;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, 'public'), resolve(here, '../../../examples/html'), resolve(here, '../../elements/dist')];
  return candidates.filter((d) => existsSync(d));
}

const dirs = staticDirs();
if (!dirs.some((d) => existsSync(join(d, 'dbx-widgets.js')))) {
  console.warn('[dbx-widgets] warning: dbx-widgets.js not found in static dirs; run `pnpm --filter @dbx-widgets/elements build` to serve the demo page.');
}

// One Databricks client (and token cache) shared by the query executor and the chat model.
const dbx = config.mode === 'databricks' ? createDatabricksClient(config) : undefined;
const executor = dbx ? createDatabricksExecutor(config, dbx) : createMockExecutor(config);
const chat = dbx && config.chat.enabled ? createDatabricksChatModel({ client: dbx, model: config.chat.model }) : undefined;
const app = createApp({ config, executor, staticDirs: dirs, ...(chat ? { chat } : {}) });
const server = app.listen(config.port, () => {
  const extra = envFileNote ? `\n  ${envFileNote}` : '';
  console.info(`[dbx-widgets] proxy listening on http://localhost:${config.port}\n  ${describeConfig(config)}${extra}\n  static: ${dirs.join(', ') || '(none)'}`);
  // Warm up (e.g. resolve the warehouse from the Genie space) so problems show at startup, not on first query.
  executor.prepare?.().then(
    (status) => console.info(`[dbx-widgets] ${status}`),
    // Log only the error code and status: Databricks messages can quote ids this log promises not to print.
    (err: { code?: string; httpStatus?: number }) =>
      console.warn(`[dbx-widgets] warning: could not prepare Databricks access (${err.code ?? 'ERROR'}${err.httpStatus ? `, HTTP ${err.httpStatus}` : ''})`),
  );
});
server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[dbx-widgets] port ${config.port} is already in use; set PORT to another port`
      : `[dbx-widgets] server error: ${err.message}`,
  );
  process.exit(1);
});
