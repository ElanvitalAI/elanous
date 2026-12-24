import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49193-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-486197',
  title: 'CLEAR proof registration and E4 mail recovery',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts';
    if (!existsSync(resolve(import.meta.dir, 'GOAL-CLEAR-FU-49193-PROOF.test.ts')) ||
        !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or registered scene missing', diff: path };
    const proofResult = await proof[0]!.run(ctx);
    if (!proofResult.ok) return proofResult;
    const result = await exercise(join(ctx.universeRoot, `mail-486197-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193', head: 'eb2c84036389a83683cc0e9113007082aa95b779', path,
    });
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 ||
        first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return { ok: false, reason: 'E4 mail or reopening mismatch', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
