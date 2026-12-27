import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const testFile = 'src/judge-butler/judge-main-red.sim.test.ts';
const testName = 'infra-error on the PR and on main (both reason null, even different causes) is never main red → still the gap';

// This is evidence for the already-green recovery path, not a repair or mutation proof.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7861B6FCE5576717F16A-PROOF',
  title: 'Run the recorded judge-main-red infra-error regression',
  async run(ctx) {
    const exactSuffix = `${testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    const result = spawnSync(process.execPath, ['test', testFile, '-t', exactSuffix], { encoding: 'utf8', timeout: 60_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `Recorded regression did not pass: ${result.error?.message ?? `exit ${result.status}`}\n${output}` };
    }
    ctx.recorder.event('recovery-main-test-green', { testFile, testName, mutation: 'not measured: no repair was made' });
    return { ok: true };
  },
}];
