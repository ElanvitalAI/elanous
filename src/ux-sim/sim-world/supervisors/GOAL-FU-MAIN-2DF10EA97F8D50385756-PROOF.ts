import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-FU-MAIN-2DF10EA97F8D50385756-PROOF';
const TEST_FILE = 'src/ux-sim/sim-world/fleet/GOAL-SUBAGENT-TOOLS-PROOF.test.ts';
const TEST_NAME = 'A long command goes on in the body’s own shell, is followed there, and ends with the body';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

/** Run the named recovery test on this checkout. The filter is the exact title, so one pass is that test. */
export function runNamedRecoveryTest(): { ok: true; output: string } | { ok: false; diff: string } {
  const command = sceneChildTestCommand([TEST_FILE, '-t', `^${TEST_NAME}$`]);
  const env = sceneChildTestEnv() as NodeJS.ProcessEnv;
  const run = spawnSync(command[0]!, command.slice(1), {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 180_000,
    env,
  });
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  if (!run.error && run.status === 0 && /^\s*1 pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output)) {
    return { ok: true, output };
  }
  return {
    ok: false,
    diff: `exit=${run.status} signal=${run.signal ?? ''} error=${run.error?.message ?? ''}\n${output.slice(-4000)}`,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'The named long-command shell test is already green, so there is no repair to take out',
  async run(ctx) {
    // C1: reproduce the recorded failure. On this checkout it passes, so the close is test evidence and no PR.
    const first = runNamedRecoveryTest();
    if (!first.ok) return simWorldFailure(first.diff, 'C1: the named test is not green');
    ctx.recorder.event('C1', { testFile: TEST_FILE, testName: TEST_NAME, pass: 1, fail: 0, pr: 'none' });

    // E1: no product repair was applied (the failure did not reproduce). Taking a repair out is not measurable;
    // running the same test again shows the recorded failure still does not come back.
    const again = runNamedRecoveryTest();
    if (!again.ok) return simWorldFailure(again.diff, 'E1: the named test failed on the second run');
    ctx.recorder.event('E1', {
      repair: 'none',
      mutation: 'not measured: no repair was made',
      testFile: TEST_FILE,
      testName: TEST_NAME,
      pass: 1,
      fail: 0,
    });

    // U1: the check that was recorded as failed runs on this checkout and passes.
    ctx.recorder.event('U1', { testFile: TEST_FILE, testName: TEST_NAME, pass: 1, fail: 0, checkout: 'current' });
    return { ok: true };
  },
}];
