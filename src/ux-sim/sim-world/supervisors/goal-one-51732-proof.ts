// GOAL-ONE-51732-PROOF — Verify codex-setup cleanup when config.toml has no START mark
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const START_LINE = /^# managed by elanous — class code credit.*\n/m;
const END_MARKER = '# end elanous class code section';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-51732-PROOF',
    title: 'Verify codex-setup cleanup when config.toml has no START mark',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, ok: boolean) => {
        ctx.recorder.event('supervisors.check', { name, ok });
        if (!ok) failures.push(name);
      };

      const home = join(ctx.universeRoot, 'customer-pc');
      mkdirSync(join(home, '.codex'), { recursive: true });
      const codex = { home, platform: process.platform };
      const cfgPath = codexConfigPath(home);
      const envPath = codexEnvPath(home);
      const statePath = codexClassStatePath(home);
      const markPath = `${statePath}.config-restored`;
      const baseSetup = {
        provider: 'fixture',
        providerId: 'class',
        profile: 'class',
        envKey: 'CLASS_TEST',
        model: 'class-model',
        apiBase: 'https://relay.example/v1',
        wireApi: 'responses',
      };

      // Case 1: config.toml has no START mark; undo must remove the managed table, END mark, and top class lines,
      // restore the parked user model, and only then remove the state file.
      const originalCfg = 'approval_policy = "never"\nmodel = "gpt-5"\n';
      writeFileSync(cfgPath, originalCfg);
      const setup1 = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_1');
      check('case1 setup failed', setup1.ok);

      const cfgNoStart1 = readFileSync(cfgPath, 'utf8').replace(START_LINE, '');
      writeFileSync(cfgPath, cfgNoStart1);

      const undo1 = await undoClassLlm(baseSetup.envKey, codex, 'grant_1');
      check('case1 undo did not clear env', undo1.envCleared);

      const finalCfg1 = readFileSync(cfgPath, 'utf8');
      check('case1 managed table stayed behind', !finalCfg1.includes('[model_providers.class]'));
      check('case1 managed provider lines stayed behind', !finalCfg1.includes('Class credit (via Elanous)') && !finalCfg1.includes(baseSetup.apiBase));
      check('case1 END mark stayed behind', !finalCfg1.includes(END_MARKER));
      check('case1 class top lines stayed behind', !finalCfg1.includes('# elanous class code'));
      check('case1 user config was lost', finalCfg1.includes('approval_policy = "never"') && finalCfg1.includes('model = "gpt-5"'));
      check('case1 state or restored mark left behind', !existsSync(statePath) && !existsSync(markPath));
      check('case1 env key left behind', !existsSync(envPath) || !readFileSync(envPath, 'utf8').includes(baseSetup.envKey));

      // Case 2: config.toml has no START mark and restoredMark already matches the dirty config; retry still cleans it.
      writeFileSync(cfgPath, originalCfg);
      const setup2 = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_2');
      check('case2 setup failed', setup2.ok);
      const cfgNoStart2 = readFileSync(cfgPath, 'utf8').replace(START_LINE, '');
      writeFileSync(cfgPath, cfgNoStart2);
      writeFileSync(markPath, `${sha(cfgNoStart2)}\n`);

      const undo2 = await undoClassLlm(baseSetup.envKey, codex, 'grant_2');
      check('case2 undo did not clear env', undo2.envCleared);
      const finalCfg2 = readFileSync(cfgPath, 'utf8');
      check('case2 managed table stayed behind', !finalCfg2.includes('[model_providers.class]'));
      check('case2 END mark stayed behind', !finalCfg2.includes(END_MARKER));
      check('case2 state or restored mark left behind', !existsSync(statePath) && !existsSync(markPath));

      if (failures.length > 0) {
        return simWorldFailure('no-start-mark-cleanup', failures.join('\n'));
      }
      return { ok: true };
    },
  },
];
