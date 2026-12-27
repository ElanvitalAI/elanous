import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/elan/elan-body-no-git.sim.test.ts';
const name = 'ELAN-BODY-NO-GIT: a document Elan in a plain folder delivers from its own contract dir — git never called · code still needs a checkout';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-903F491C5599E478069A-PROOF',
  title: 'Recovery: the named no-git test passes on this checkout',
  async run(ctx) {
    // Main was already green: this verifies the test, not an unmade repair or its removal.
    const run = spawnSync(process.execPath, ['test', file, '-t', name], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output) || !output.includes(`(pass) ${name}`)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'named test did not pass exactly once');
    }
    ctx.recorder.event('named-test-green', { file, test: name, pass: 1, fail: 0 });
    return { ok: true };
  },
}];
