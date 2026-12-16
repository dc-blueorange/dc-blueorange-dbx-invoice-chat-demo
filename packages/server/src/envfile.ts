import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export class EnvFileError extends Error {
  override readonly name = 'EnvFileError';
}

/**
 * Load KEY=value pairs from a dotenv-style file into `env`. Variables that are already set win,
 * so an exported value always overrides the file. Error messages name the path, never a value.
 *
 * A relative path resolves against `baseDir` (default: INIT_CWD, the directory pnpm was run from, else cwd).
 * Requires Node >= 20.12 (util.parseEnv); it is imported only when an env file is actually used.
 */
export async function readEnvFile(
  path: string,
  env: Record<string, string | undefined> = process.env,
  baseDir: string = process.env.INIT_CWD ?? process.cwd(),
): Promise<{ path: string; loaded: number }> {
  const full = isAbsolute(path) ? path : resolve(baseDir, path);
  let text: string;
  try {
    text = readFileSync(full, 'utf8');
  } catch (err) {
    throw new EnvFileError(`cannot read env file ${full} (${(err as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  const util = await import('node:util');
  if (typeof util.parseEnv !== 'function') throw new EnvFileError('DBX_ENV_FILE needs Node.js 20.12 or newer');
  const parsed = util.parseEnv(text) as Record<string, string>;
  let loaded = 0;
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined || env[key] === '') {
      env[key] = value;
      loaded++;
    }
  }
  return { path: full, loaded };
}
