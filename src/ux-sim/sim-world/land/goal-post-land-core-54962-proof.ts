// The existing fleet scene drives placement with synthetic board, main and host facts.
import { simWorldScenarios as fleetScenes } from '../fleet/again-needs-a-cause.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-54962-PROOF',
  title: 'Waiting goals complete on the next placement',
  async run(ctx) {
    return fleetScenes[0]!.run(ctx);
  },
}];
