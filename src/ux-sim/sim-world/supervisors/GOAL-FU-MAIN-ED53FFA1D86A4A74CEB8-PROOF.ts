import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE.test.ts';
const testName = 'R7-1 · /bin/zsh: one outside tsc';
const repo = resolve(import.meta.dir, '../../../..');

// The reported test passed on clean main 1bc2e6fca94a5be35c9ae394c8cd1549855c5ebd.
// No repair was made, so a repair-removal (E1) result cannot be claimed.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-ED53FFA1D86A4A74CEB8-PROOF',
  title: 'The reported zsh host slot reservation test runs and passes',
  async run(ctx) {
    if (!existsSync('/bin/zsh')) return simWorldFailure('/bin/zsh is missing', 'the reported conditional test cannot run');
    const result = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery.test-failure', { testFile, testName, status: result.status, output });
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(output.slice(-3000), `reported test failed or did not run: ${result.error?.message ?? result.status}`);
    }
    return { ok: true };
  },
}];
