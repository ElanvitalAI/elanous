import { simWorldScenarios as notes } from './union-notes-are-not-code.js';
import type { SimWorldScenario } from '../types.js';

// Run both report formats through the real union implementation, including their refusal paths.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...notes[0]!,
  id: 'GOAL-LAND-REPAIR-61501-PROOF',
  title: 'Union reports and code work together after the repair',
}];
