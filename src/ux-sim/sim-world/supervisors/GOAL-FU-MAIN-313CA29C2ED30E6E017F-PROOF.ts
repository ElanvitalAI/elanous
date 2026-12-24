import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { conductorProof } from './fu-recovery-1904-conductor.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-313CA29C2ED30E6E017F';
const testFile = 'scripts/release-loop/resume-recut-gate-waive.test.ts';
const testName = 'a re-cut run stopped at gate start is waived without re-measuring and reaches traffic-gate-passed';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-313CA29C2ED30E6E017F-PROOF',
  title: 'Re-cut regression, failed capsule retry and simulated open PR harvest',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', testName], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return { ok: false, diff: `Named test did not pass: ${result.error?.message ?? `exit ${result.status}`}\n${output}` };
    }
    const failure = await conductorProof(ctx.universeRoot, cell);
    if (failure) return { ok: false, diff: failure };
    ctx.recorder.event('fu-main-retry-harvest', { test: testName, cell, pr: 'simulated' });
    return { ok: true };
  },
}];
