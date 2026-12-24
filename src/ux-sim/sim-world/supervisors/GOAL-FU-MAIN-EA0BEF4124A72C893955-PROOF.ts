import { spawnSync } from 'node:child_process';
import { simWorldScenarios as spotScenarios } from './GOAL-SPOT-DIRECT-BATCH-NO-HARVEST-PROOF.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const testFile = 'src/ux-sim/sim-world/fleet/fleet-canary-after-rail.sim.test.ts';
const testName = 'spot placement still refuses direct local and remote code batches';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-EA0BEF4124A72C893955-PROOF',
  title: 'Fleet spot canary runs with an isolated universe and rejects the old missing-root fixture',
  async run(ctx) {
    // The pre-repair test supplied only a recorder. Run that same fixture against the actual scene:
    // it must fail for the observed missing path, not for an unrelated exception or a successful run.
    let oldFixtureError: unknown;
    try {
      await spotScenarios[0]!.run({ recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    } catch (error) {
      oldFixtureError = error;
    }
    if (!(oldFixtureError instanceof TypeError) || !oldFixtureError.message.includes('paths[0]')) {
      return simWorldFailure(String(oldFixtureError), 'old missing-root fixture did not reproduce the failure');
    }
    ctx.recorder.event('old-fixture-red', { error: 'ERR_INVALID_ARG_TYPE' });

    // Exercise the named test through the real Bun entry point. A failed spawn, timeout, empty
    // output or a filtered-out test is not green. This runs on the checked-out revision, not a claim
    // that a proposed repair has already landed on main.
    const run = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
      encoding: 'utf8', timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named fleet canary test did not pass');
    }
    ctx.recorder.event('named-test-green', { file: testFile, test: testName, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
