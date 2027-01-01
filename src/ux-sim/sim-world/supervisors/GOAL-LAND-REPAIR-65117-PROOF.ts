import { simWorldScenarios as prChange } from './fu-edge-public-tree-import-before-land-c1.js';
import { simWorldScenarios as mainLanding } from './promise-kept-public-tree-import-before-land.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65117-PROOF',
  title: 'PR #65117 worktree/archive fallback and main landing import gates both pass',
  async run(ctx) {
    const edge = await prChange[0]!.run(ctx);
    if (!edge.ok) return edge;
    return mainLanding[0]!.run(ctx);
  },
}];
