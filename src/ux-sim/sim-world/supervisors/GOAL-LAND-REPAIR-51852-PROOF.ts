import { simWorldScenarios as cleanup } from '../land/FLEET-GRAPH-CLEANUP.js';
import type { SimWorldScenario } from '../types.js';

// The contract and the land pack exercise the same real graph and resource fixtures.
export const simWorldScenarios: SimWorldScenario[] = [{
  ...cleanup[0]!, id: 'GOAL-LAND-REPAIR-51852-PROOF',
}];
