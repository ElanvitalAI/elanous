import { spawnSync } from 'node:child_process';
import { capsuleScenario } from './GROK-BRAIN-IN-CAPSULE-SUBAGENT.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-964922DC24D8F54EEADC-PROOF';
const capsule = capsuleScenario(id);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The capsule payer path and its pinned regression test pass',
  async run(ctx) {
    const result = await capsule.run(ctx);
    if (!result.ok) return result;
    // The landed repair is an assertion in this test, not a product change.
    // Run the actual assertion as well as the real synthetic capsule path above.
    const test = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-PROOF.sim.test.ts'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 90_000,
    });
    ctx.recorder.event('pinned-regression', { status: test.status, signal: test.signal, error: test.error?.message });
    if (test.error || test.signal || test.status !== 0) {
      return simWorldFailure(`pinned regression failed: ${test.error?.message ?? test.signal ?? test.status}`, 'pinned regression test exits 0');
    }
    return { ok: true };
  },
}];
