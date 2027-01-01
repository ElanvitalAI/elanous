import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as repaired } from './case-repair-8f82dc19-5343-1-rest-w2.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61549-PROOF',
  title: 'Saved cut details and machine reasons survive together',
  run: repaired[0]!.run,
}];
