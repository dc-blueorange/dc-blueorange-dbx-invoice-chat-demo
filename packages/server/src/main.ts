import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { ConfigError, describeConfig, loadConfig } from './config.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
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

const app = createApp({ config, staticDirs: dirs });
const server = app.listen(config.port, () => {
  console.info(`[dbx-widgets] proxy listening on http://localhost:${config.port}\n  ${describeConfig(config)}\n  static: ${dirs.join(', ') || '(none)'}`);
});
server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `[dbx-widgets] port ${config.port} is already in use; set PORT to another port`
      : `[dbx-widgets] server error: ${err.message}`,
  );
  process.exit(1);
});
