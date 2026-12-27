import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/judge-butler/judge-main-red.sim.test.ts';
const name = 'known-red and passing measurements each clear the infra gap once the failed slot is retried$';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-58A493F49F3106490860-PROOF',
  title: 'Recovery: run the named judge-main-red test on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; it does not claim a repair or a mutation test.
    const run = spawnSync(process.execPath, ['test', file, '-t', name], { encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', {
      file,
      test: 'known-red and passing measurements each clear the infra gap once the failed slot is retried',
      pass: 1,
      fail: 0,
    });
    return { ok: true };
  },
}];
