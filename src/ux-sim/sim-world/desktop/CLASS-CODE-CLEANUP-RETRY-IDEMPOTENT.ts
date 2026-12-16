// CLASS-CODE-CLEANUP-RETRY-IDEMPOTENT — an original config.toml that already holds a leftover class-tagged line, together
// with a damaged .env end marker: the first `eln grant codex --undo` restores the backup and fails on the key. The marker
// is then fixed and the retry clears the key. The leftover line from the original must still be there, because the config
// restore was recorded and the retry skipped the config step. Real part: undoClassLlm. 🔗 내부 문서 `COMPUTE-GRANT` §9c
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-CLEANUP-RETRY-IDEMPOTENT',
  title: 'A retry after a restored Codex config skips the config step and keeps the original bytes',
  async run(ctx) {
    const home = mkdtempSync(join(tmpdir(), 'class-retry-'));
    const fail = (why: string) => ({ ok: false as const, diff: why });
    try {
      const codex = { home, platform: process.platform };
      const llm = { provider: 'fixture', providerId: 'fixture', envKey: 'CLASS_TEST', profile: 'class', model: 'fixture' };
      const cfgPath = codexConfigPath(home);
      const envPath = codexEnvPath(home);
      const statePath = codexClassStatePath(home);
      mkdirSync(join(home, '.codex'), { recursive: true });
      const original = 'model = "their-model" # elanous class code\n';
      writeFileSync(cfgPath, original);
      const applied = await applyClassLlm({ ...llm, apiBase: 'fixture:relay', wireApi: 'responses', key: randomUUID() }, codex, 'grant_a');
      if (!applied.ok) return fail('setup failed');
      const env = readFileSync(envPath, 'utf8');
      const endLine = env.trimEnd().split('\n').at(-1)! + '\n';
      writeFileSync(envPath, env.slice(0, -endLine.length));
      const first = await undoClassLlm(llm.envKey, codex, 'grant_a');
      ctx.recorder.event('class-code.undo-retry', { pass: 'first', cleared: first.envCleared, code: first.code ?? null, seed: ctx.seed });
      if (first.envCleared || first.code !== 'env-cleanup-failed') return fail('first undo did not stop on the damaged marker');
      if (readFileSync(cfgPath, 'utf8') !== original) return fail('first undo did not restore the original config');
      if (!existsSync(statePath)) return fail('first undo dropped the restore state');
      if (readFileSync(statePath + '.config-restored', 'utf8').trim() !== sha(original)) return fail('config restore was not recorded');
      writeFileSync(envPath, endLine + env);
      const retry = await undoClassLlm(llm.envKey, codex, 'grant_a');
      const kept = readFileSync(cfgPath, 'utf8');
      const envAfter = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
      ctx.recorder.event('class-code.undo-retry', { pass: 'retry', cleared: retry.envCleared, bytesKept: kept === original, keyGone: !envAfter.includes('CLASS_TEST'), stateGone: !existsSync(statePath), seed: ctx.seed });
      if (!retry.envCleared) return fail('retry did not clear the key');
      if (kept !== original) return fail('retry rewrote the restored config');
      if (envAfter.includes('CLASS_TEST')) return fail('retry left the key');
      if (existsSync(statePath)) return fail('retry left the restore state');
      return { ok: true as const };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
