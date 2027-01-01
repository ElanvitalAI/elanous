import { simWorldScenarios as original } from './wingrid-results-one-table.js';
import type { SimWorldScenario } from '../types.js';

// Run the original scene, including its table and incomplete-part assertions, under this cell's ID.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'WINGRID-RESULTS-ONE-TABLE-REST-OPEN',
  title: 'Open result parts as one table',
}];
