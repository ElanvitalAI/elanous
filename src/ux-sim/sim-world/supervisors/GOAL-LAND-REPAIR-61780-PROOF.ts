import { simWorldScenarios as claimScenarios } from './mission-run-one-per-goal-rest-hq-atomic-claim.js';
import type { SimWorldScenario } from '../types.js';

// The existing scenario drives two real mission workers against the HQ claim handler.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61780-PROOF',
  title: 'Mission claims survive the merge and exclude competing workers',
  run: ctx => claimScenarios[0]!.run(ctx),
}];
