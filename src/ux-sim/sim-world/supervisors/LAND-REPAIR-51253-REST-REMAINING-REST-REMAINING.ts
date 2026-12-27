import { simWorldScenarios as existing } from './LAND-REPAIR-51253-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the original real landing tick proof so the earlier contract stays pinned.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...existing[0]!,
  id: 'LAND-REPAIR-51253-REST-REMAINING-REST-REMAINING',
  title: 'Preserve the sealed receipt landing proof',
}];
