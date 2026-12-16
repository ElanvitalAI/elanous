import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from './codex-setup.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// #46918 r3d: an original config.toml that already holds a leftover class-tagged line, plus a damaged .env end marker.
// The first undo restores the backup, then key cleanup fails. A retry must not run codexConfigWithoutClass over the
// restored bytes — that would delete the leftover line that was in the original.
test('a retry after a restored config and a failed key cleanup keeps the original config bytes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'undo-retry-'));
  try {
    const codex = { home, platform: process.platform };
    const llm = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'fixture' };
    const cfgPath = codexConfigPath(home);
    const envPath = codexEnvPath(home);
    const statePath = codexClassStatePath(home);
    mkdirSync(join(home, '.codex'), { recursive: true });
    const original = 'model = "their-model" # elanous class code\n';
    writeFileSync(cfgPath, original);
    expect((await applyClassLlm({ ...llm, apiBase: 'fixture:relay', wireApi: 'responses', key: randomUUID() }, codex, 'grant_a')).ok).toBe(true);
    const env = readFileSync(envPath, 'utf8');
    const endLine = env.trimEnd().split('\n').at(-1)! + '\n';
    writeFileSync(envPath, env.slice(0, -endLine.length)); // damaged end marker
    const first = await undoClassLlm(llm.envKey, codex, 'grant_a');
    expect(first.envCleared).toBe(false);
    expect(first.code).toBe('env-cleanup-failed');
    expect(readFileSync(cfgPath, 'utf8')).toBe(original);
    expect(existsSync(statePath)).toBe(true);
    writeFileSync(envPath, endLine + env); // marker fixed; the key is still there
    const retry = await undoClassLlm(llm.envKey, codex, 'grant_a');
    expect(retry.envCleared).toBe(true);
    expect(readFileSync(cfgPath, 'utf8')).toBe(original);
    expect(sha(readFileSync(cfgPath, 'utf8'))).toBe(sha(original));
    expect(readFileSync(envPath, 'utf8')).not.toContain('CLASS_TEST');
    expect(existsSync(statePath)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
