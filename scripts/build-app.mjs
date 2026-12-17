#!/usr/bin/env node
// Build a self-contained Databricks App into dist-app/:
//   server.mjs   the proxy, bundled with all dependencies (no npm install needed)
//   public/      the demo page and the dbx-widgets.js element bundle
//   app.yaml     the Databricks App manifest
//   package.json { "type": "module" }, no dependencies
//
// Run `pnpm build:app` (it builds the elements bundle first), then deploy with:
//   databricks apps deploy <app-name> --source-code-path <workspace path> --profile <profile>
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-app');
const elementsDist = join(root, 'packages/elements/dist');

if (!existsSync(join(elementsDist, 'dbx-widgets.js'))) {
  console.error('packages/elements/dist/dbx-widgets.js is missing; run `pnpm --filter @dbx-widgets/elements build` first (or use `pnpm build:app`).');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'public'), { recursive: true });

await build({
  entryPoints: [join(root, 'packages/server/src/main.ts')],
  outfile: join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  legalComments: 'linked',
  // express and its dependencies are CommonJS and call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __dbxCreateRequire } from 'node:module'; const require = __dbxCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});

cpSync(join(root, 'examples/html'), join(out, 'public'), { recursive: true });
for (const file of ['dbx-widgets.js', 'dbx-widgets.js.map', 'dbx-widgets.mjs', 'dbx-widgets.mjs.map']) {
  if (existsSync(join(elementsDist, file))) cpSync(join(elementsDist, file), join(out, 'public', file));
}

writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify({ name: 'dbx-widgets-app', private: true, type: 'module', scripts: { start: 'node server.mjs' } }, null, 2)}\n`,
);

cpSync(join(root, 'packages/server/app.yaml'), join(out, 'app.yaml'));

console.info(`Built Databricks App in ${out}\n  try it locally: DBX_MOCK=true PORT=8790 node dist-app/server.mjs`);
