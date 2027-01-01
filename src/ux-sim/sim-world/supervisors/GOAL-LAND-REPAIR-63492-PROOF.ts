import { simWorldScenarios as tableScenarios } from '../desktop/wingrid-results-parts-table.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...tableScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-63492-PROOF',
  title: 'Office parts are gathered without losing incomplete results',
}];
