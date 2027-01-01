import { join } from 'node:path';
import { simWorldScenarios as mainScenes } from './FORGE-BRANCHES-PROVEN.js';
import { simWorldScenarios as prScenes } from './PROMISE-KEPT-FORGE-BRANCHES-PROVEN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63724-PROOF',
  title: 'Current-main proof and branch cleanup preserve both contracts',
  async run(ctx) {
    for (const [name, scenes] of [['main', mainScenes], ['pr', prScenes]] as const) {
      const scene = scenes[0];
      if (!scene) return { ok: false, diff: `Missing ${name} forge scene` };
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
