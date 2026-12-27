import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/judge-butler/judge-main-red.sim.test.ts';
const name = 'infra-only blocks signing and mixed results preserve the measured regression gap$';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6B8E3EBB597ECAAFFB6C-PROOF',
  title: 'Recovery: run the named infra-only and mixed regression gap test on this checkout',
  async run(ctx) {
    // This scene checks the current checkout; it does not claim a repair or a mutation test.
    const run = spawnSync(process.execPath, ['test', file, '-t', name], { encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', {
      file,
      test: 'infra-only blocks signing and mixed results preserve the measured regression gap',
      pass: 1,
      fail: 0,
    });
    return { ok: true };
  },
}];
