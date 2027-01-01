import { simWorldScenarios as productionProof } from './GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62057-PROOF',
  title: 'Review production drought is detected and its missing detection turns the proof red',
  async run(ctx) {
    // Seed 1 runs the isolated product ablation; seed 2 also empties both input directories.
    for (const seed of [1, 2]) {
      const result = await productionProof[0]!.run({ ...ctx, seed });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
