// Re-run both landed proofs: strict rejection and preservation, plus saved-graph boundaries.
import { simWorldScenarios as landedProofs } from './land-repair-55974-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-55974-PROOF',
  title: 'Unknown Weave fields are rejected without losing namespaced data',
  async run(ctx) {
    for (const id of ['GOAL-LAND-REPAIR-55974-PROOF', 'GOAL-LAND-REPAIR-66294-PROOF']) {
      const proof = landedProofs.find(scenario => scenario.id === id);
      if (!proof) return { ok: false, diff: `Missing proof ${id}` };
      const result = await proof.run(ctx);
      if (!result.ok) return { ok: false, diff: `${id}: ${result.diff ?? 'proof failed'}` };
    }
    return { ok: true };
  },
}];
