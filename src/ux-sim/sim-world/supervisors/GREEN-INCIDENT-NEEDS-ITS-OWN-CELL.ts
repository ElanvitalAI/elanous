import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './INCIDENT-CLOSES-ONLY-FOR-ITS-CELL.js';

// The existing scene measures goal, cell, root and matching cases through sweepFailures.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-INCIDENT-NEEDS-ITS-OWN-CELL',
  title: 'A landed incident needs its own recovery cell',
  run: ctx => existing[0]!.run(ctx),
}];
