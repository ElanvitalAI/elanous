import { simWorldScenarios as scenarios } from '../ops/fail-struct-bb1c0c1324ed65935e87-1142.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scenario => ({
  ...scenario,
  id: 'GOAL-FAIL-STRUCT-BB1C0C1324ED65935E87-1142-PROOF',
}));
