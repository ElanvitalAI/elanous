import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './DONE-CELL-ANSWERS-FOR-ITS-RECEIPT.js';

// Reuse the real inbox sweep and all four independently reported cases.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...existing[0]!,
  id: 'GREEN-DONE-CELL-CHECKS-ITS-RECEIPT',
}];
