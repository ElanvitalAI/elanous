import { simWorldScenarios as proofScenarios } from './goal-case-repair-8ec85858-4058-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-60926-PROOF',
  title: 'Unnamed fleet outcomes retain evidence, retry once when carded, and escalate without false repetition',
  async run(ctx) {
    const original = proofScenarios.find(s => s.id === 'GOAL-CASE-REPAIR-8EC85858-4058-1-PROOF');
    if (!original) return simWorldFailure('Original proof scene is missing', 'Original proof scene is missing');
    return original.run(ctx);
  },
}];
