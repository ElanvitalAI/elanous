import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/DESK-HOST-SLOTS-FROM-FACTS.sim.test.ts';
const testName = 'supervisors/DESK-HOST-SLOTS-FROM-FACTS sim scenario passes and matches shard';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4E548B67D79EF37881BE-PROOF',
  title: 'Run the recorded recovery test, without claiming a repair was removed',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const run = spawnSync('bun', ['test', testFile, '--test-name-pattern', testName], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    ctx.recorder.event('recovery-test', { file: testFile, name: testName, status: run.status, output });
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`Recovery test did not pass exactly once: ${run.error?.message ?? ''}\n${output}`);
    }
    ctx.recorder.event('repair-removal', { status: 'not-measured', reason: 'The test was already green before any repair.' });
    return { ok: true };
  },
}];
