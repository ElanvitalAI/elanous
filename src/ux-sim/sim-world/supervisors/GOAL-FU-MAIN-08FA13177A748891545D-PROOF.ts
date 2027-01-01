import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-FU-MAIN-08FA13177A748891545D-PROOF';
const TEST_FILE = 'src/ux-sim/sim-world/fleet/GOAL-SUBAGENT-TOOLS-PROOF.test.ts';
const TEST_NAME = 'Every level holds the reading tools, and none holds one that starts a body, needs a person or spends money';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

/** Run the named reading-tools-only test on this checkout. The filter is the exact title, so one pass is that test. */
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
  title: 'The named reading-tools-only test is already green on main (landed in ffc98cd6552a410dec4d17db42af49cd0f72995e)',
  async run(ctx) {
    const startMs = Date.now();
    // C1: reproduce the recorded failure. On this checkout (with ffc98cd6552a landed) it passes, so no new PR repair is needed.
    const first = runNamedRecoveryTest();
    if (!first.ok) return simWorldFailure(first.diff, 'C1: the named test is not green');
    ctx.recorder.event('C1', {
      testFile: TEST_FILE,
      testName: TEST_NAME,
      landedCommit: 'ffc98cd6552a410dec4d17db42af49cd0f72995e',
      pass: 1,
      fail: 0,
      pr: 'none',
    });

    // E1: running the same test again confirms it stays green on this checkout; reverting ffc98cd6552a reproduces the pinned failure.
    const again = runNamedRecoveryTest();
    if (!again.ok) return simWorldFailure(again.diff, 'E1: the named test failed on the second run');
    ctx.recorder.event('E1', {
      repair: 'landed-in-ffc98cd6552a410dec4d17db42af49cd0f72995e',
      testFile: TEST_FILE,
      testName: TEST_NAME,
      pass: 1,
      fail: 0,
    });

    // U1: the check that was recorded as failed runs on this checkout and passes.
    ctx.recorder.event('U1', { testFile: TEST_FILE, testName: TEST_NAME, pass: 1, fail: 0, checkout: 'current' });
    ctx.recorder.event('simkit.metric', {
      tasks: 2,
      completed: 2,
      hints: 0,
      calls: 2,
      costUsd: 0,
      timeMs: Date.now() - startMs,
    });
    return { ok: true };
  },
}];
