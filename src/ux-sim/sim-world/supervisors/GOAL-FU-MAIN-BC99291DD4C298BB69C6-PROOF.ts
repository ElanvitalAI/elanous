import { spawnSync } from 'node:child_process';
import { conductorProof } from './fu-recovery-1904-conductor.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-BC99291DD4C298BB69C6';
const testName = 'cleanup on run-timeout keeps __GATE_REMOTE_INFRA=run-timeout as the last stderr line and retries transient rm failure';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-BC99291DD4C298BB69C6-PROOF',
  title: 'Timeout cleanup is tested before a failed capsule is replaced and harvested',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', 'src/self-implement/gate-remote.test.ts', '-t', testName], { encoding: 'utf8', timeout: 60000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `Timeout cleanup regression did not pass: ${run.error?.message ?? `exit ${run.status}`}\n${output}` };
    }
    const failure = await conductorProof(ctx.universeRoot, cell);
    if (failure) return { ok: false, diff: failure };
    ctx.recorder.event('fu-main-retry-harvest', { test: testName, cell });
    return { ok: true };
  },
}];
