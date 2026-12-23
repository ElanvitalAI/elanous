// CLASS-CODE-LOCAL-CLEANUP-REPAIR:
// 1. Student edits base_url / env_key / wire_api inside our config.toml section: both re-setup and undo preserve those edited lines.
// 2. With config START marker deleted, restoredMark write succeeds while config.toml write fails: retry still cleans config.toml and clears state.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, undoClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

const START_LINE = /^# managed by elanous — class code credit.*\n/m;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-LOCAL-CLEANUP-REPAIR',
  title: 'Preserve student section edits on re-setup/undo and retry config cleanup after write failure',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean) => {
      ctx.recorder.event('desktop.check', { name, ok });
      if (!ok) failures.push(name);
    };
    const home = mkdtempSync(join(tmpdir(), 'class-cleanup-repair-'));
    try {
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
      mkdirSync(join(home, '.codex'), { recursive: true });

      // Finding 1: student edits base_url, env_key, wire_api inside our section; re-setup and undo must keep them.
      const mine = 'approval_policy = "never"\n';
      writeFileSync(cfgPath, mine);
      const first = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_1');
      check('finding1 setup failed', first.ok);
      const editedBase = 'base_url = "https://student-custom.example/v1"';
      const editedEnv = 'env_key = "STUDENT_CUSTOM_KEY"';
      const editedWire = 'wire_api = "chat"';
      const cfgWithEdits = readFileSync(cfgPath, 'utf8')
        .replace(`base_url = "${baseSetup.apiBase}"`, editedBase)
        .replace(`env_key = "${baseSetup.envKey}"`, editedEnv)
        .replace(`wire_api = "${baseSetup.wireApi}"`, editedWire);
      writeFileSync(cfgPath, cfgWithEdits);

      const reSetup = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_2');
      check('finding1 re-setup failed', reSetup.ok);
      const afterReSetup = readFileSync(cfgPath, 'utf8');
      check('finding1 re-setup dropped student base_url', afterReSetup.includes(editedBase));
      check('finding1 re-setup dropped student env_key', afterReSetup.includes(editedEnv));
      check('finding1 re-setup dropped student wire_api', afterReSetup.includes(editedWire));

      const undoneAfterReSetup = await undoClassLlm(baseSetup.envKey, codex, 'grant_2');
      check('finding1 undo after re-setup failed', undoneAfterReSetup.envCleared);
      const afterUndo1 = readFileSync(cfgPath, 'utf8');
      check('finding1 undo after re-setup dropped student base_url', afterUndo1.includes(editedBase));
      check('finding1 undo after re-setup dropped student env_key', afterUndo1.includes(editedEnv));
      check('finding1 undo after re-setup dropped student wire_api', afterUndo1.includes(editedWire));
      check('finding1 undo after re-setup left class provider', !afterUndo1.includes('model_providers.class'));

      // Direct undo after editing inside section (no re-setup in between)
      writeFileSync(cfgPath, mine);
      const directSetup = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_3');
      check('finding1 direct setup failed', directSetup.ok);
      writeFileSync(cfgPath, readFileSync(cfgPath, 'utf8').replace(`base_url = "${baseSetup.apiBase}"`, editedBase));
      const directUndo = await undoClassLlm(baseSetup.envKey, codex, 'grant_3');
      check('finding1 direct undo failed', directUndo.envCleared);
      check('finding1 direct undo dropped student base_url', readFileSync(cfgPath, 'utf8').includes(editedBase));

      // Finding 2: START marker deleted, restoredMark write succeeds, config.toml write fails; retry must clean config.toml.
      writeFileSync(cfgPath, mine);
      const f2Setup = await applyClassLlm({ ...baseSetup, key: randomUUID() }, codex, 'grant_4');
      check('finding2 setup failed', f2Setup.ok);
      const cfgNoStart = readFileSync(cfgPath, 'utf8').replace(START_LINE, '');
      writeFileSync(cfgPath, cfgNoStart);

      const tmpBlocker = `${cfgPath}.${process.pid}.eln-tmp`;
      mkdirSync(tmpBlocker);
      let threw = false;
      try {
        await undoClassLlm(baseSetup.envKey, codex, 'grant_4');
      } catch {
        threw = true;
      } finally {
        rmSync(tmpBlocker, { recursive: true, force: true });
      }
      check('finding2 injected config write failure did not throw', threw);
      check('finding2 restoredMark was not written before config write failure', existsSync(markPath));
      check('finding2 state was lost on config write failure', existsSync(statePath));

      const retry = await undoClassLlm(baseSetup.envKey, codex, 'grant_4');
      check('finding2 retry did not clear env', retry.envCleared);
      const finalCfg = readFileSync(cfgPath, 'utf8');
      check('finding2 retry left class model_provider or model', !finalCfg.includes('# elanous class code'));
      check('finding2 retry lost original config', finalCfg.includes('approval_policy = "never"'));
      check('finding2 retry left state or mark', !existsSync(statePath) && !existsSync(markPath));
      check('finding2 retry left env key', !existsSync(envPath) || !readFileSync(envPath, 'utf8').includes(baseSetup.envKey));

      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
