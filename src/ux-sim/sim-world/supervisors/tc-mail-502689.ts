import { join } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-502689',
  title: 'Hourly federation health hand proof and E4 recovery for mail 502689',
  async run(ctx) {
    // Check the existing real proof, pack registration, and isolated hand-board lookup.
    const proof = await handProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    // The E4 helper dispatches the synthetic request, checks its exact mail body,
    // and reopens on a changed head and on the supplied scene in an isolated universe.
    const result = await exercise(join(ctx.universeRoot, `mail-502689-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: '5e7332e8dc84295b26c3b1799e3b9689c7c12faf',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    });
    ctx.recorder.event('tc-mail-502689.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'mail 502689 E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
