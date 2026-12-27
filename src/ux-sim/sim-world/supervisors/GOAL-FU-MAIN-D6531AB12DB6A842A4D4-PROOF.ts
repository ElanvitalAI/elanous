import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/elan-organ/subagent-harvest.test.ts';
const name = '^SUBAGENT-HARVEST-PR-REFUSED$';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D6531AB12DB6A842A4D4-PROOF',
  title: 'Recovery: run the named SUBAGENT-HARVEST-PR-REFUSED test on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; the named test was already green on origin/main.
    const run = spawnSync(process.execPath, ['test', file, '-t', name], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', { file, test: 'SUBAGENT-HARVEST-PR-REFUSED', pass: 1, fail: 0 });
    return { ok: true };
  },
}];
