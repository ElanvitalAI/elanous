import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';
import { CELL, simWorldScenarios as landScenes } from '../land/child-harness-pregate-from-host.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-PREGATE-FROM-HOST-3-PROOF',
  title: 'Registered land pregate recovers the failed head after the child exits',
  async run(ctx) {
    const pack = loadSimWorldPack('land', DEFAULT_SIM_WORLD_PACK_ROOT);
    const row = pack.scenarios.find(entry => entry.id === CELL);
    const scene = landScenes.find(entry => entry.id === row?.id);
    if (!scene || row?.module !== 'src/ux-sim/sim-world/land/child-harness-pregate-from-host.ts') {
      return { ok: false, diff: 'Missing or misrouted land pregate scene' };
    }
    return scene.run(ctx);
  },
}];
