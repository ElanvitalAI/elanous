import { simWorldScenarios as unionScenes } from './union-pattern-teammates.js';
import type { SimWorldScenario } from '../types.js';

// The union scene enters the real captain and report-validation paths with external bodies faked.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64196-PROOF',
  title: 'Union teammates deliver reports through the real captain',
  run: ctx => unionScenes[0]!.run(ctx),
}];
