import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/ux-sim/sim-world/elan-organ/fleet-desktop-capsule-detail.test.ts';
const TEST_NAME = 'GOAL-FLEET-DESKTOP-CAPSULE-DETAIL-PROOF';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export function verifyMainTest(): { ok: true; testFile: string; testName: string } | { ok: false; diff: string } {
  const run = spawnSync('bun', ['test', TEST_FILE, '-t', TEST_NAME], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
  const combined = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  if (run.status === 0 && /\b1 pass\b/.test(combined) && /\b0 fail\b/.test(combined)) {
    return { ok: true, testFile: TEST_FILE, testName: TEST_NAME };
  }
  const diff = `bun test ${TEST_FILE} -t ${TEST_NAME} exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`;
  return { ok: false, diff };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-038970391F7927BEBBDC-PROOF',
  title: 'GOAL-FLEET-DESKTOP-CAPSULE-DETAIL-PROOF passes on main',
  async run(ctx) {
    const c1 = verifyMainTest();
    if (!c1.ok) return simWorldFailure(c1.diff, 'GOAL-FU-MAIN-038970391F7927BEBBDC-PROOF C1 failed');
    assert.equal(c1.testFile, TEST_FILE);
    assert.equal(c1.testName, TEST_NAME);
    ctx.recorder.event('recovery.test-green', { testFile: c1.testFile, testName: c1.testName });
    return { ok: true };
  },
}];
