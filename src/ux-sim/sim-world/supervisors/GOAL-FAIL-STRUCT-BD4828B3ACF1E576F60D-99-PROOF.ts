import { simWorldScenarios as landed } from '../ops/fail-struct-bd4828b3acf1e576f60d-99.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed regression: it injects the original failure and exercises the real repair.
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-BD4828B3ACF1E576F60D-99-PROOF',
  title: 'Fleet placement failure is reproduced and repaired',
  run: landed[0]!.run,
}];
