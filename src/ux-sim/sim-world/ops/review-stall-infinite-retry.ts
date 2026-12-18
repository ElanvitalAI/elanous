import type { SimWorldScenario } from '../types.js';
import { proveStallBudget } from '../supervisors/goal-review-stall-infinite-retry-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-STALL-INFINITE-RETRY',
  title: 'Stalled reviews return to the owner at the per-head budget',
  run: proveStallBudget,
}];
