import { simWorldScenarios as land } from '../land/land-hold-owner-expiry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...land[0]!,
  id: 'CORE-FINDINGS-OTHER-5-REST-C3',
}];
