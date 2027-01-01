// Run the existing guardian proof under the cell's C1 scene identifier.
import { simWorldScenarios as guardianScenarios } from '../../elan-sim/scenes/guardian/elan-sweep-guardian-ledger-bloat.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...guardianScenarios[0]!,
  id: 'ELAN-SWEEP-GUARDIAN-LEDGER-BLOAT-C1',
  title: 'Guardian ledger patrol stays clear',
}];
