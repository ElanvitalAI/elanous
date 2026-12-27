import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const testFile = 'src/judge-butler/judge-main-red.sim.test.ts';
const testName = 'seed 1 · graph';
const root = resolve(import.meta.dir, '../../../..');

// This scene measures the already-green path only; no repair or mutation is claimed.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C0B60F617AF01A8A5960-PROOF',
  title: 'Run the recorded main-red judge regression',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return { ok: false, diff: `Named regression did not pass: ${result.error?.message ?? `exit ${result.status}`}\n${output}` };
    }
    ctx.recorder.event('recovery-main-test-green', {
      testFile, testName, output: output.slice(-1000),
      mutation: 'not measured: no repair was made',
      postRepair: 'not measured: main was already green',
    });
    return { ok: true };
  },
}];
