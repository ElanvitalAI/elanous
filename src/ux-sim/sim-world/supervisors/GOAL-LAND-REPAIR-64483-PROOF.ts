import { simWorldScenarios as ruleScenarios } from '../nexus/RULE-ONLY-WHEN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64483-PROOF',
  title: 'Both rule condition formats act through the real API',
  run: (ctx) => ruleScenarios[0]!.run(ctx),
}];
