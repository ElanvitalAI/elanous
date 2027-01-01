import { simWorldScenarios as fleetScenarios } from '../fleet/REPAIR-CHECK-ASKED-ONCE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...fleetScenarios[0]!,
  id: 'REBUILD-PR-57809-PROOF',
}];
