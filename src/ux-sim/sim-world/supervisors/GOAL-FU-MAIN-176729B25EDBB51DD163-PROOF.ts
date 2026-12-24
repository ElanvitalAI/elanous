import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE.test.ts';
const testName = 'C1/E1/U1 · 8 ready cars fan out with cached probe; no host exceeds measured slot cap (2 and 2) and all 8 land';

// This is evidence for the already-green recovery path, not a repair or mutation proof.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-176729B25EDBB51DD163-PROOF',
  title: 'Run the recorded host slot reserve regression',
  async run(ctx) {
    const exactName = `^${testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    const result = spawnSync(process.execPath, ['test', testFile, '-t', exactName], { encoding: 'utf8', timeout: 60_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `Recorded regression did not pass: ${result.error?.message ?? `exit ${result.status}`}\n${output}` };
    }
    ctx.recorder.event('recovery-main-test-green', { testFile, testName, mutation: 'not measured: no repair was made' });
    return { ok: true };
  },
}];
