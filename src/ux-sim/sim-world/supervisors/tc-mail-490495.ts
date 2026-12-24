import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as proof } from './GOAL-CLEAR-FU-49193-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490495',
  title: 'CLEAR proof is discoverable and missing scenes reopen',
  async run(ctx) {
    const testPath = resolve(import.meta.dir, 'GOAL-CLEAR-FU-49193-PROOF.test.ts');
    if (!existsSync(testPath) || !simWorldScenes('supervisors')?.has('GOAL-CLEAR-FU-49193-PROOF') ||
        sceneModule('supervisors', 'GOAL-CLEAR-FU-49193-PROOF') !== 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.ts')
      return { ok: false, reason: 'CLEAR proof test or registered scene missing', diff: testPath };
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    const e4 = await exercise(join(ctx.universeRoot, 'e4'), ctx.seed);
    if (e4.first.runs !== 1 || e4.first.supply !== 1 || e4.newHead !== 'scene-missing' || e4.supplied !== 'door-failed' || e4.supply !== 2)
      return { ok: false, reason: 'E4 did not resume on head change or scene appearance', diff: JSON.stringify(e4) };
    return { ok: true };
  },
}];
