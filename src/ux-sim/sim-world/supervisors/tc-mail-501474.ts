import { join } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as previousProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-501474',
  title: 'Hourly health hand proof and E4 recovery for mail 501474',
  async run(ctx) {
    const proof = await previousProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    const result = await exercise(join(ctx.universeRoot, `mail-501474-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: '6443a7efd589b71c22203681a69e0f2b72e20709',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts',
    });
    ctx.recorder.event('tc-mail-501474.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'mail 501474 E4 recovery mismatch', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
