import { join } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as previousProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-505038',
  title: 'Hourly health hand proof and E4 recovery for mail 505038',
  async run(ctx) {
    // Check the real proof test, its pack, and hand-board lookup in an isolated universe.
    const proof = await previousProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    // The dispatcher sends the exact missing-scene mail and retries after a head or scene change.
    const result = await exercise(join(ctx.universeRoot, `mail-505038-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: '0945bce25d179677c2d46dba356d889d2d0a13f0',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    });
    ctx.recorder.event('tc-mail-505038.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'mail 505038 E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
