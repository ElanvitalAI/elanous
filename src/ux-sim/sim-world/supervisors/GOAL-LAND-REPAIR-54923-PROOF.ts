import { simWorldScenarios as source } from '../ops/ledger-writes-only-real-changes.js';
import type { SimWorldScenario } from '../types.js';

// PR #54923's measurement-only ledger filtering is already landed on main via #59444 (held-overlay).
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...source[0]!,
  id: 'GOAL-LAND-REPAIR-54923-PROOF',
}];
