// Preserve the existing focused casing proof and its real review-pick path.
// This scene does not claim a main-wide typecheck or a landed PR.
import { simWorldScenarios as proofScenarios } from './goal-main-types-e199dd08ccad-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-E199DD08CCAD-REST-REMAINING',
    title: 'Review-pick casing remains consistent',
    async run(ctx) {
      const proof = proofScenarios[0];
      if (proofScenarios.length !== 1 || proof?.id !== 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF') {
        return simWorldFailure('missing-casing-proof', 'Expected the original focused casing proof');
      }
      const result = await proof.run(ctx);
      if (!result.ok) return result;
      ctx.recorder.event('main-types.remaining-focused-proof', { proof: 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF' });
      return { ok: true };
    },
  },
];
