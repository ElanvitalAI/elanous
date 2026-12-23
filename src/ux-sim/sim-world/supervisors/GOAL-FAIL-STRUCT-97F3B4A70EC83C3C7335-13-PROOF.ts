import { simWorldScenarios as landedScenarios } from '../ops/fail-struct-97f3b4a70ec83c3c7335-13.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed regression: real catchTick receives individual landings, parked
// queue entries, and a genuinely stalled car, and verifies the submitted failure.
export const simWorldScenarios: SimWorldScenario[] = [{
  ...landedScenarios[0]!,
  id: 'GOAL-FAIL-STRUCT-97F3B4A70EC83C3C7335-13-PROOF',
}];
