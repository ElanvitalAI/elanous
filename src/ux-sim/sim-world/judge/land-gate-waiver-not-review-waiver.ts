// Reuse the land device's incident proof: it runs the real admission and land tick on isolated
// files, checking the bundled stamp, three open core musts, crown signature and later FAIL.
import { simWorldScenarios as landProof } from '../land/GOAL-LAND-GATE-WAIVER-NOT-REVIEW-WAIVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GATE-WAIVER-NOT-REVIEW-WAIVER',
  title: 'Gate waivers do not waive review',
  async run(ctx) {
    return landProof[0]!.run(ctx);
  },
}];
