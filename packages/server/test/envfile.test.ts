import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EnvFileError, readEnvFile } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'dbxw-env-'));
const file = join(dir, 'app.env');
writeFileSync(file, '# comment\nDATABRICKS_HOST=adb-9.example.net\nDATABRICKS_TOKEN="dapi-very-secret"\nGENIE_SPACE_ID=sp1\nEMPTY_ME=filled\n');

describe('readEnvFile', () => {
  it('loads variables without overriding ones already set', async () => {
    const env: Record<string, string | undefined> = { GENIE_SPACE_ID: 'from-shell', EMPTY_ME: '' };
    const r = await readEnvFile(file, env);
    expect(env).toEqual({ DATABRICKS_HOST: 'adb-9.example.net', DATABRICKS_TOKEN: 'dapi-very-secret', GENIE_SPACE_ID: 'from-shell', EMPTY_ME: 'filled' });
    expect(r).toEqual({ path: file, loaded: 3 });
  });

  it('resolves relative paths against the given base directory', async () => {
    const env: Record<string, string | undefined> = {};
    expect((await readEnvFile('app.env', env, dir)).path).toBe(file);
    expect(env.GENIE_SPACE_ID).toBe('sp1');
  });

  it('reports a missing file by path only', async () => {
    const err = await readEnvFile(join(dir, 'nope.env'), {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EnvFileError);
    expect((err as Error).message).toContain('nope.env');
    expect((err as Error).message).not.toContain('dapi');
  });
});
