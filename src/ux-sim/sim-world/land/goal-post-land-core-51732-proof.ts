// Regression for the failed config write after a START marker is removed.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51732-PROOF',
  title: 'Cleanup retries after a missing start marker',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'customer');
    mkdirSync(join(home, '.codex'), { recursive: true });
    const deps = { home, platform: process.platform };
    const cfg = codexConfigPath(home), state = codexClassStatePath(home);
    const setup = { provider: 'fixture', providerId: 'class', profile: 'class', envKey: 'CLASS_TEST', model: 'class-model', apiBase: 'https://relay.example/v1', wireApi: 'responses', key: 'synthetic-key' };
    writeFileSync(cfg, 'model = "personal"\napproval_policy = "never"\n');
    const applied = await applyClassLlm(setup, deps, 'owner');
    if (!applied.ok) return simWorldFailure('setup', 'synthetic setup failed');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/^# managed by elanous — class code credit.*\n/m, ''));
    // Block only the config's atomic temp file. The restored mark is written first.
    const obstacle = `${cfg}.${process.pid}.eln-tmp`;
    mkdirSync(obstacle);
    let failed = false;
    try { await undoClassLlm('CLASS_TEST', deps, 'owner'); } catch { failed = true; }
    const dirty = readFileSync(cfg, 'utf8');
    const retained = existsSync(state) && existsSync(`${state}.config-restored`);
    rmSync(obstacle, { recursive: true });
    const result = await undoClassLlm('CLASS_TEST', deps, 'owner');
    const clean = readFileSync(cfg, 'utf8');
    const checks: Record<string, boolean> = {
      'write failure is not success': failed && retained && dirty.includes('[model_providers.class]') && dirty.includes('# end elanous class code section'),
      'retry removes table and markers': result.envCleared && !clean.includes('[model_providers.class]') && !clean.includes('# end elanous class code section') && !clean.includes('# managed by elanous — class code credit') && !existsSync(state) && !existsSync(`${state}.config-restored`),
      'personal configuration preserved': clean.includes('model = "personal"') && clean.includes('approval_policy = "never"'),
    };
    for (const [name, ok] of Object.entries(checks)) ctx.recorder.event('cleanup.check', { name, ok });
    const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failures.length ? simWorldFailure('cleanup-retry', failures.join(', ')) : { ok: true };
  },
}];
