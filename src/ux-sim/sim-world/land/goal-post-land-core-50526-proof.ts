// Partial proof: lost state must not make edited provider values look managed.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, eraseClassKey, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50526-PROOF', title: 'Preserve classroom edits during undo',
  async run(ctx) {
    for (const action of ['reconfigure', 'undo'] as const) {
      const home = join(ctx.universeRoot, `class-${ctx.engine}-${ctx.seed}-${action}`);
      const deps = { home, platform: 'linux' as const, protect: () => {} };
      const setup = { provider: 'test', apiBase: 'https://class.test', providerId: 'class', profile: 'class', envKey: 'CLASS_KEY', model: 'class-model', wireApi: 'responses', key: 'synthetic-key' };
      if (!(await applyClassLlm(setup, deps)).ok) return { ok: false, reason: 'setup failed', diff: action };
      const path = codexConfigPath(home);
      let text = readFileSync(path, 'utf8');
      text = text.replace('base_url = "https://class.test"', 'base_url = "https://student.test"').replace('env_key = "CLASS_KEY"', 'env_key = "STUDENT_KEY"').replace('wire_api = "responses"', 'wire_api = "student-wire"');
      writeFileSync(path, text);
      rmSync(codexClassStatePath(home));
      if (action === 'reconfigure') {
        // Lost state makes the key ambiguous; clear it manually before a new setup.
        rmSync(codexEnvPath(home));
        if (!(await applyClassLlm(setup, deps)).ok) return { ok: false, reason: 'reconfigure failed', diff: action };
      } else await undoClassLlm(setup.envKey, deps);
      const result = existsSync(path) ? readFileSync(path, 'utf8') : '';
      for (const expected of ['# kept from the class code section # base_url = "https://student.test"', '# kept from the class code section # env_key = "STUDENT_KEY"', '# kept from the class code section # wire_api = "student-wire"']) {
        if (!result.includes(expected)) return { ok: false, reason: 'student provider edit lost', diff: `${action}: ${expected}` };
      }
    }
    for (const edit of ['added', 'modified'] as const) {
      const home = join(ctx.universeRoot, `env-${ctx.engine}-${ctx.seed}-${edit}`);
      const deps = { home, platform: 'win32' as const, protect: () => {} };
      const setup = { provider: 'test', apiBase: 'https://class.test', providerId: 'class', profile: 'class', envKey: 'CLASS_KEY', model: 'class-model', wireApi: 'responses', key: 'synthetic-key' };
      if (!(await applyClassLlm(setup, deps, 'grant')).ok) return { ok: false, reason: 'env setup failed', diff: edit };
      const path = codexEnvPath(home);
      const env = readFileSync(path, 'utf8');
      const changed = edit === 'added' ? env.replace('# end elanous class code key', 'CLASS_KEY=student-added\n# end elanous class code key') : env.replace('CLASS_KEY=synthetic-key', 'CLASS_KEY=student-edited');
      writeFileSync(path, changed);
      eraseClassKey(deps, 'grant', 'CLASS_KEY');
      const result = await undoClassLlm('CLASS_KEY', deps, 'grant');
      const actual = existsSync(path) ? readFileSync(path, 'utf8') : '';
      if (edit === 'added' && (!result.envCleared || !actual.includes('CLASS_KEY=student-added\n') || actual.includes('synthetic-key'))) return { ok: false, reason: 'student same-name line lost', diff: edit };
      if (edit === 'modified' && (result.envCleared || actual !== changed || !existsSync(codexClassStatePath(home)))) return { ok: false, reason: 'student edited key not safely retained', diff: edit };
    }
    {
      const home = join(ctx.universeRoot, `retry-${ctx.engine}-${ctx.seed}`);
      const deps = { home, platform: 'linux' as const, protect: () => {} };
      const setup = { provider: 'test', apiBase: 'https://class.test', providerId: 'class', profile: 'class', envKey: 'CLASS_KEY', model: 'class-model', wireApi: 'responses', key: 'synthetic-key' };
      if (!(await applyClassLlm(setup, deps, 'grant')).ok) return { ok: false, reason: 'retry setup failed', diff: 'setup' };
      const cfg = codexConfigPath(home), env = codexEnvPath(home), state = codexClassStatePath(home);
      const damaged = readFileSync(cfg, 'utf8').split('\n').filter(l => !l.startsWith('# managed by elanous — class code credit')).join('\n');
      writeFileSync(cfg, damaged);
      // A directory at the real temporary-file path makes the config write fail after the recovery record is written.
      const obstacle = `${cfg}.${process.pid}.eln-tmp`;
      mkdirSync(obstacle);
      let failed = false;
      try { await undoClassLlm('CLASS_KEY', deps, 'grant'); } catch { failed = true; }
      if (!failed || !existsSync(`${state}.config-restored`) || !existsSync(state) || readFileSync(cfg, 'utf8') !== damaged || !readFileSync(env, 'utf8').includes('CLASS_KEY=synthetic-key')) return { ok: false, reason: 'failed write lost recovery state', diff: 'first undo' };
      rmSync(obstacle, { recursive: true });
      const retry = await undoClassLlm('CLASS_KEY', deps, 'grant');
      const after = existsSync(cfg) ? readFileSync(cfg, 'utf8') : '';
      if (!retry.configChanged || !retry.envCleared || after.includes('model_providers.class') || after.includes('model_provider = "class"') || existsSync(env) || existsSync(state)) return { ok: false, reason: 'retry left classroom configuration', diff: 'retry' };
    }
    return { ok: true };
  },
}];
