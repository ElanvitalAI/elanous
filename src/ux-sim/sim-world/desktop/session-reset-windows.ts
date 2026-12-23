// Partial evidence only: this scene must remain red until all session state and doctor are covered.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyClassLlm, codexConfigPath, codexEnvPath } from '../../../kit/compute-grant/codex-setup.js';
import { resetCodexClassSession } from '../../../onboarding/session-reset.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SESSION-RESET-WINDOWS',
  title: 'Partial: preview and clear managed Codex classroom configuration',
  async run(ctx) {
    for (const platform of ['win32', 'linux'] as const) {
      const home = join(ctx.universeRoot, platform);
      mkdirSync(join(home, '.codex'), { recursive: true });
      const deps = { home, platform, env: {}, protect: () => {} };
      const cfg = codexConfigPath(home), env = codexEnvPath(home);
      writeFileSync(cfg, 'model = "personal"\n');
      writeFileSync(env, 'PERSONAL=yes\n');
      const applied = await applyClassLlm({ provider: 'fixture', apiBase: 'https://example.test', providerId: 'class', profile: 'class', envKey: 'CLASS_TEST', model: 'class-model', wireApi: 'responses', key: 'synthetic-secret' }, deps, 'grant-fixture');
      assert.equal(applied.ok, true);
      writeFileSync(cfg, readFileSync(cfg, 'utf8') + '\n# personal edit\n');
      writeFileSync(env, readFileSync(env, 'utf8') + '\nPERSONAL_EDIT=yes\n');
      const lines: string[] = [];
      const result = await resetCodexClassSession(deps, { out: line => lines.push(line), confirm: async () => {
        assert.equal(lines[0], 'Partial reset preview: remove Elanous-managed class settings and key from:');
        return true;
      } });
      assert.equal(result, 'partial');
      assert.match(readFileSync(cfg, 'utf8'), /# personal edit/);
      assert.doesNotMatch(readFileSync(cfg, 'utf8'), /class-model/);
      assert.match(readFileSync(env, 'utf8'), /PERSONAL_EDIT=yes/);
      assert.doesNotMatch(readFileSync(env, 'utf8'), /synthetic-secret/);
      ctx.recorder.event('session-reset.partial', { platform, result });
    }
    return simWorldFailure('Session reset is incomplete', 'Grant seats, other session tokens, caches, desktop profile, real-device evidence and clean doctor remain.');
  },
}];
