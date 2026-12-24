import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49225-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-493299',
  title: 'CLEAR proof discovery and E4 recovery for mail 493299',
  async run(ctx) {
    const path = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.test.ts';
    if (!existsSync(resolve(import.meta.dir, 'GOAL-CLEAR-FU-49225-PROOF.test.ts')) ||
        !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49225-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49225-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49225-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or registered scene missing', diff: path };
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    const e4 = await exercise(join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49225', head: 'e89efc04bb80dd9e4c51bd052f3f72d339b06749', path,
    });
    ctx.recorder.event('e4.scene-missing', e4);
    const f = e4.first;
    if (f.runs !== 1 || f.breakerOpen || f.supply !== 1 || f.receipts !== 1 || f.verdict !== 'scene-missing' ||
        f.counted !== 0 || f.signs !== 0 || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume on head change or scene appearance', diff: JSON.stringify(e4) };
    return { ok: true };
  },
}];
