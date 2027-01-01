import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as savedRuns } from './SIX-WAYS-KEPT-AND-OPENED-AGAIN.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...savedRuns[0]!,
  id: 'SIX-WAYS-KEPT-AND-OPENED-AGAIN-REST-OPEN',
}];
