import { simWorldScenarios as reviewScenarios } from '../supervisors/review-loop-reads-check-line-green.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...reviewScenarios[0]!,
  id: 'GOAL-POST-LAND-CORE-51721-PROOF',
}];
