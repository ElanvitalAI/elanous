import { simWorldScenarios as retentionProof } from '../land/goal-post-land-core-62422-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62564-PROOF',
  title: 'Both workspace retention proofs run together',
  async run(ctx) {
    return retentionProof[0]!.run(ctx);
  },
}];
