import { repairTargetProof } from '../land/DROPPED-GREEN-IS-CHECKED-AGAIN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62725-PROOF',
  title: 'Dropped green repair targets submit repair after a failed independent check',
  async run(ctx) {
    const failure = await repairTargetProof(ctx);
    return failure ? { ok: false, reason: 'repair target lost', diff: failure } : { ok: true };
  },
}];
