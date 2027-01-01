import { failedGoalPlacedAgainThenHarvested } from '../fleet/failed-goal-placed-again.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// CLEAR-FU-49307 proof: verifies via the real fleet-conductor graph nodes
// (nodePlace, nodeHarvest, nodeAutopsy) that CLEAR-FU-49307 is placed again
// after its first capsule fails and harvested while its PR is open.
// (The historical four-hour clear-sweep module from #50417 was retired in #62957.)
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CLEAR-FU-49307-PROOF',
    title: 'CLEAR-FU-49307 is placed again after its first capsule fails and harvested with PR open',
    async run(ctx) {
      try {
        failedGoalPlacedAgainThenHarvested(ctx, 'CLEAR-FU-49307');
      } catch (error) {
        return simWorldFailure(String(error), 'CLEAR-FU-49307 is not placed again or not harvested');
      }
      return { ok: true };
    },
  },
];
