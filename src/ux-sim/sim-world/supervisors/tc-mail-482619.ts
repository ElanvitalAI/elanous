import { join } from 'node:path';
import { simWorldScenarios as registeredProof } from './tc-mail-490495.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482619',
  title: 'CLEAR proof registration and E4 recovery',
  async run(ctx) {
    const registered = await registeredProof[0]!.run(ctx);
    if (!registered.ok) return registered;
    // exercise verifies the exact synthetic request body in the real TC mail store.
    const result = await exercise(join(ctx.universeRoot, `mail-482619-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193',
      head: 'bdc4babacdeeb59d42cc44f3c28b13a6c2349e6c',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts',
    });
    ctx.recorder.event('tc-mail-482619.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 ||
        first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return { ok: false, reason: 'E4 did not handle the request and resume on scene or head change', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
