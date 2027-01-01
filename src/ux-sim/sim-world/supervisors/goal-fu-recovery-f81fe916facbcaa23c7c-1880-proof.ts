import { failedGoalPlacedAgainThenHarvested } from '../fleet/failed-goal-placed-again.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F81FE916FACBCAA23C7C-1880-PROOF',
  title: 'Failed capsule is placed again and harvested',
  async run(ctx) {
    failedGoalPlacedAgainThenHarvested(ctx, 'FU-RECOVERY-F81FE916FACBCAA23C7C-1880');
    return { ok: true };
  },
}];
