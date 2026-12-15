import { simWorldScenarios as judgeScenarios } from '../judge/review-capacity-stale-source.js';
import type { SimWorldScenario } from '../types.js';

// The board's proof runs the same production-backed judge scene, including its
// independent failed-read universe; do not duplicate or weaken the checks here.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...judgeScenarios[0]!,
  id: 'GOAL-REVIEW-CAPACITY-STALE-SOURCE-PROOF',
}];
