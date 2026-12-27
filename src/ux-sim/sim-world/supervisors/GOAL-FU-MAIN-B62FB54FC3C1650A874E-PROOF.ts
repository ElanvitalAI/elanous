import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/expect-load.test.ts';
const id = 'GOAL-FU-MAIN-B62FB54FC3C1650A874E-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: no failing test was named; the focused clean-main check is green',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', file], { encoding: 'utf8', timeout: 120_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b10 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'focused clean-main check did not pass exactly 10 tests');
    }
    ctx.recorder.event('focused-test-green', { file, pass: 10, fail: 0 });
    return { ok: true };
  },
}];
