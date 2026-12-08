import { join } from 'node:path';
import { simWorldScenarios as canaryScenes } from '../supervisors/rail-canary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-CANARY-LADDER-GRAPH',
    title: 'Rail canary attributes failures, honors policy wait, re-probes after restart, and refuses an unhealthy target',
    async run(ctx) {
      const edges = ['SUP-CANARY-PREINSTALL-STALL', 'SUP-CANARY-RESTART-HEALS', 'SUP-CANARY-BAD-TARGET', 'SUP-CANARY-REGRESS', 'SUP-CANARY-WAIT-BEFORE-RESTART'];
      for (const id of edges) {
        const scene = canaryScenes.find(candidate => candidate.id === id);
        if (!scene) throw new Error(`Missing canary scene ${id}`);
        const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, id) });
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
];
