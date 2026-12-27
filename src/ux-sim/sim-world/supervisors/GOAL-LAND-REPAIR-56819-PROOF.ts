import { simWorldScenarios as existing } from './GOAL-M5-HARNESS-CHILD-LOCAL-TAB-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the extended real-path scene: one implementation and its original assertions.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56819-PROOF',
  title: 'Repaired harness-child retry and landing review',
  run: ctx => existing[0]!.run(ctx),
}];
