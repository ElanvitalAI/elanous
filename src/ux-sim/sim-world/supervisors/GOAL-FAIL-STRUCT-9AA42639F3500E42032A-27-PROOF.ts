import { simWorldScenarios as landedScenes } from '../ops/fail-struct-9aa42639f3500e42032a-27.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed catchTick regression: it injects low landing rate, verifies
// owner repair and no failure-inbox submission, recovery, recurrence and migration.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...landedScenes[0]!,
  id: 'GOAL-FAIL-STRUCT-9AA42639F3500E42032A-27-PROOF',
}];
