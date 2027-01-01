import { simWorldScenarios as original } from './case-repair-4c55897e-6576-1-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the original product-path proof under this landing repair's contract.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'GOAL-LAND-REPAIR-61217-PROOF',
  title: 'Readback routing and ownerless handling survive the landing repair',
}];
