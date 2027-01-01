import { simWorldScenarios as debate } from '../fleet/six-ways-a-debate-ends-in-a-decision.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62848-PROOF',
  title: 'A debate retries broken turns without reporting an undecided round as done',
  async run(ctx) {
    return debate[0]!.run(ctx);
  },
}];
