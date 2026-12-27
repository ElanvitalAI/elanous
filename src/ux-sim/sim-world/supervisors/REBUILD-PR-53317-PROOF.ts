import { simWorldScenarios as original } from './COREFIX-53267-1.js';
import type { SimWorldScenario } from '../types.js';

// The source PR's behavior is already present on main. Run its original
// synthetic regression under the rebuild contract's stable proof name.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'REBUILD-PR-53317-PROOF',
  title: 'PR #53317 legacy envelopes and restart regression',
}];
