import { simWorldScenarios as debate } from '../fleet/six-ways-a-debate-ends-in-a-decision.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64116-PROOF',
  title: 'A debate finishes with a decision or an honest unresolved record',
  async run(ctx) {
    return debate[1]!.run(ctx);
  },
}];
