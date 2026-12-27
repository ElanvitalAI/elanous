// Run the original cell's complete checks through the shipped failure-inbox entry point.
import { simWorldScenarios as original } from './failure-inbox-one-cell-per-cause.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FAILURE-INBOX-ONE-CELL-PER-CAUSE',
  title: 'Failure inbox keeps one recovery cell per distinct cause',
  run: original[0]!.run,
}];
