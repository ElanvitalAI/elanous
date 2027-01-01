import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as pwaScenes } from '../land/goal-post-land-core-59350-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61847-PROOF',
  title: 'PWA host migration and boundary behavior from PR #61847',
  async run(ctx) {
    for (const id of ['GOAL-POST-LAND-CORE-59350-MAIN-PROOF', 'GOAL-POST-LAND-CORE-59350-PROOF']) {
      const scene = pwaScenes.find(item => item.id === id);
      if (!scene) return { ok: false, diff: `Missing PWA proof scene: ${id}` };
      const universeRoot = join(ctx.universeRoot, id);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
