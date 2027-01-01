import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const file = 'src/cli/pr-cli-base-guard.test.ts';
const name = 'real land path runs the real remote Git worker with fork head and upstream base boundaries';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E26A00537F0D6313FFF6-PROOF',
  title: 'Recovery: run the named fork-head remote Git worker land test on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; the named test was already green on origin/main (30s budget repair #59277).
    const run = spawnSync(process.execPath, ['test', file, '-t', name], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', { file, test: name, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
