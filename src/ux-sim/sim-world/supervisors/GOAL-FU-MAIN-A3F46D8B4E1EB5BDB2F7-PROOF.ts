import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/fleet/subagent-no-stall.test.ts';
const testName = 'SUBAGENT-NO-STALL passes in both SimKit engines';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A3F46D8B4E1EB5BDB2F7-PROOF',
  title: 'The original no-stall check runs in both engines',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', testFile, '-t', `^${testName}$`], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery.test-failure', { testFile, testName, status: result.status, output });
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(output.slice(-3000), `no-stall test failed or did not finish: ${result.error?.message ?? result.status}`);
    }
    return { ok: true };
  },
}];
