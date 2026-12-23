import { simWorldScenarios as scenarios } from '../ops/fail-struct-21382a6914fc3934ef8d-426.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scenario => ({
  ...scenario,
  id: 'GOAL-FAIL-STRUCT-21382A6914FC3934EF8D-426-PROOF',
}));
