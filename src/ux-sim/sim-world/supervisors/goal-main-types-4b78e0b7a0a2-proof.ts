import { strict as assert } from 'node:assert';
import { simWorldScenarios as existingProof } from './goal-main-types-b876579d2b57-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-4B78E0B7A0A2-PROOF',
  title: 'Mail scenario failure outcome typechecks and runs',
  async run(ctx) {
    const proof = existingProof[0];
    if (!proof) throw new Error('Mail typecheck proof is not registered');
    const outcome = await proof.run(ctx);
    assert.deepEqual(outcome, { ok: true });
    return { ok: true };
  },
}];
