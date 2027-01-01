import { simWorldScenarios as retention } from '../land/goal-post-land-core-62422-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62507-PROOF',
  title: 'Failed workspace copies survive pressure until retention expires',
  run: ctx => retention[0]!.run(ctx),
}];
