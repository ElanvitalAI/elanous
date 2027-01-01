import { simWorldScenarios as original } from '../fleet/one-failure-in-many-prs-is-repaired-once-rest-c2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63267-PROOF',
  title: 'Waiting repairs resume with the current head failure',
  run: ctx => original[0]!.run(ctx),
}];
