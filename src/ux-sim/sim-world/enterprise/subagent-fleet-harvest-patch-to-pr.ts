// Main already implements the shared child/subagent completion path. This board scene
// runs its real Git, ship/salvage, handoff and nodeHarvest proofs with a fake PR transport.
// Each proof checks independent literals (one harvest, one PR, PR 123, no-change,
// retained +after patch) and compares child/subagent outcome envelopes.
import { join } from 'node:path';
import { realSubagentHarvest } from './subagent-harvest-real.js';
import { simWorldScenarios as harvestProofs } from '../elan-organ/GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const requiredProofs = [
  'GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF',
  'SUBAGENT-HARVEST-NO-COMMIT',
  'SUBAGENT-HARVEST-PR-REFUSED',
  'SUBAGENT-LOCAL-HARVEST-PR',
  'SUBAGENT-LOCAL-HARVEST-NO-COMMIT',
  'SUBAGENT-LOCAL-HARVEST-PR-REFUSED',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-FLEET-HARVEST-PATCH-TO-PR',
  title: 'Subagent patches share the child harvest envelope and PR door',
  async run(ctx) {
    for (const id of requiredProofs) {
      const proof = harvestProofs.find(scene => scene.id === id);
      if (!proof) return { ok: false, diff: `Missing harvest proof: ${id}` };
      const result = await proof.run({ ...ctx, scenarioId: id, universeRoot: join(ctx.universeRoot, id) });
      ctx.recorder.event('subagent-harvest.proof', { id, ...result });
      if (!result.ok) return result;
    }
    return realSubagentHarvest({ ...ctx, universeRoot: join(ctx.universeRoot, 'real-subagent') });
  },
}];
