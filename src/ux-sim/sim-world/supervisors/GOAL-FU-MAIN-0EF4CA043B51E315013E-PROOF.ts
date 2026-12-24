import { spawnSync } from 'node:child_process';
import { conductorProof } from './fu-recovery-1904-conductor.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-0EF4CA043B51E315013E';
const testFile = 'src/ux-sim/sim-world/ops/fu-recovery-e88bb9b37048626021d8-875.sim.test.ts';
const testName = 'lost capsule reaches its field captain without a second recovery cell';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0EF4CA043B51E315013E-PROOF',
  title: 'The lost capsule regression runs and a failed goal is retried and harvested',
  async run(ctx) {
    // Run the actual test file, not a recorded or synthesized test result.
    const run = spawnSync(process.execPath, ['test', testFile], { encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !output.includes(`(pass) ${testName}`) || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `Lost capsule test did not pass: ${run.error?.message ?? `exit ${run.status}`}\n${output}` };
    }
    const failure = await conductorProof(ctx.universeRoot, cell);
    if (failure) return { ok: false, diff: failure };
    ctx.recorder.event('fu-main-retry-harvest', { test: testName, cell });
    return { ok: true };
  },
}];
