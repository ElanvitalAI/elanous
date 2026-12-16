import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOwnCodexKey } from './setup.js';
import { undoClassLlm } from '../kit/compute-grant/codex-setup.js';
import { loadGrantPolicy } from '../kit/compute-grant/policy.js';

test('own key uses policy provider, preserves original bytes on undo and refuses a conflicting line', async () => {
  const home = mkdtempSync(join(tmpdir(), 'byok-'));
  try {
    const dir = join(home, '.codex'); mkdirSync(dir);
    const config = join(dir, 'config.toml'); const env = join(dir, '.env');
    const before = 'model = "original"\n'; writeFileSync(config, before); writeFileSync(env, 'OTHER=value');
    const deps = { home, platform: process.platform };
    const spec = loadGrantPolicy().llmKeys.openrouter!;
    const result = await applyOwnCodexKey('openrouter', 'synthetic-own-key', deps);
    expect(result.ok).toBe(true);
    expect(readFileSync(config, 'utf8')).toContain(`base_url = "${spec.apiBase}"`);
    expect(readFileSync(env, 'utf8')).toContain(`${spec.codex.envKey}=synthetic-own-key`);
    if (process.platform !== 'win32') expect(statSync(env).mode & 0o777).toBe(0o600);
    await undoClassLlm(spec.codex.envKey, deps);
    expect(readFileSync(config, 'utf8')).toBe(before); expect(readFileSync(env, 'utf8')).toBe('OTHER=value');
    writeFileSync(env, `${spec.codex.envKey}=personal\n`);
    expect((await applyOwnCodexKey('openrouter', 'another', deps)).ok).toBe(false);
    expect(readFileSync(env, 'utf8')).toBe(`${spec.codex.envKey}=personal\n`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
