import { simWorldScenarios as repair } from './cause-elsewhere-b92c1ef165.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the original repair together with the current main-red placement and never-on-main paths.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66506-PROOF',
  title: 'A witnessed repair and main-red filtering work together',
  async run(ctx) {
    return repair[0]!.run(ctx);
  },
}];
