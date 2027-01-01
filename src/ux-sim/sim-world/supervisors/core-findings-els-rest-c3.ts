import { simWorldScenarios as original } from './pool-assign-picks-busy-hand.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'CORE-FINDINGS-ELS-REST-C3',
}];
