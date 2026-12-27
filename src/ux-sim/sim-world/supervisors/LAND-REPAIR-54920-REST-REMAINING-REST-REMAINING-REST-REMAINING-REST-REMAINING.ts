import { simWorldScenarios as priorScenarios } from './LAND-REPAIR-54920-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the prior real landing-door proof so its refusal and admission checks
// remain pinned. GitHub merge and a real receipt require separate evidence.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...priorScenarios[0]!,
  id: 'LAND-REPAIR-54920-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING',
}];
