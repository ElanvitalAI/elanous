import { simWorldScenarios as decomposeScenes } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-DECOMPOSE-GRAPH-C02727',
  title: 'Decomposition preserves replan, dependency wave, and small-goal routing behavior',
  async run(ctx) {
    for (const id of ['DECOMPOSE-CYCLE-REPLAN', 'DECOMPOSE-BIG-FIVE', 'DECOMPOSE-TINY-UNTOUCHED']) {
      const scene = decomposeScenes.find((candidate) => candidate.id === id);
      if (!scene) return { ok: false, diff: `Missing decomposition scene ${id}` };
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return { ...outcome, diff: `${id}: ${outcome.diff}` };
    }
    return { ok: true };
  },
}];
