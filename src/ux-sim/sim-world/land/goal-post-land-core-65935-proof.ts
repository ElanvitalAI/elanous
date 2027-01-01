import { simWorldScenarios as fleetScenes } from '../fleet/FLEET-ENDED-TREE-GOES.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the real cleanup entrance and its synthetic HQ and safety fixtures.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65935-PROOF',
  title: 'Fleet cleanup retains an unanswered HQ save',
  run: (ctx) => fleetScenes[0]!.run(ctx),
}];
