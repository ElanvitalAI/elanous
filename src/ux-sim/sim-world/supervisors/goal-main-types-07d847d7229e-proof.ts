// This cell records the same compiler failure as the existing capacity admission proof.
import { simWorldScenarios as capacityProof } from './goal-main-types-fc5432349f60-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-07D847D7229E-PROOF',
  title: 'Capacity admission type and behavior remain valid',
  async run(ctx) {
    const proof = capacityProof.find(scene => scene.id === 'GOAL-MAIN-TYPES-FC5432349F60-PROOF');
    if (!proof) return { ok: false, diff: 'Capacity admission proof is missing' };
    return proof.run(ctx);
  },
}];
