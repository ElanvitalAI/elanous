import { join } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as priorProof } from './tc-mail-495525.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/supervisors/GOAL-FED-HEALTH-HOURLY-HEAL-PROOF.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-498297',
  title: 'Hourly federation health proof and E4 resume for mail 498297',
  async run(ctx) {
    // Existing proof checks the actual hand file, its test, pack registration, and
    // discovery through a synthetic release board in this isolated universe.
    const proof = await priorProof[0]!.run(ctx);
    if (!proof.ok) return proof;
    // The dispatcher creates and checks the exact synthetic mail body, and tries
    // both a changed head and a subsequently supplied scene.
    const result = await exercise(join(ctx.universeRoot, `mail-498297-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'FED-HEALTH-HOURLY-HEAL',
      head: 'a2bdc67a5f214bfdb478e5f5b6bdd5fccbdba40c',
      path: hand,
    });
    ctx.recorder.event('tc-mail-498297.e4', result);
    const f = result.first;
    if (f.runs !== 1 || f.breakerOpen !== false || f.supply !== 1 || f.receipts !== 1 ||
        f.verdict !== 'scene-missing' || f.counted !== 0 || f.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume after scene or head change', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
