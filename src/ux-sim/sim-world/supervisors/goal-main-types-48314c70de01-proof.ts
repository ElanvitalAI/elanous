import { simWorldScenarios as lateTypeProof } from './goal-main-types-515b81723526-proof.js';
import type { SimWorldScenario } from '../types.js';

// The earlier repair addresses the same recorded diagnostics and exercises the
// same real store path. Keep one set of checks so both receipts stay aligned.
export const simWorldScenarios: readonly SimWorldScenario[] = lateTypeProof.map(scenario => ({
  ...scenario,
  id: 'GOAL-MAIN-TYPES-48314C70DE01-PROOF',
  title: 'Event rule late types and store path remain safe',
}));
