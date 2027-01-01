import { simWorldScenarios as makerScenarios } from '../fleet/six-ways-different-subscriptions-at-one-table.js';
import type { SimWorldScenario } from '../types.js';

/** Run the shipped work-together entry with a simulated subscription door and bodies. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64291-PROOF',
  title: 'Independent subscriptions survive the work-together merge',
  async run(ctx) {
    return makerScenarios[0]!.run(ctx);
  },
}];
