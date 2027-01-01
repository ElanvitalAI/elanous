import { simWorldScenarios as landScenarios } from '../land/goal-post-land-core-59418-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61118-PROOF',
  title: 'Salvage and shipment retain their evidence and boundaries',
  async run(ctx) {
    // Run the landed synthetic proof unchanged, including its no-change boundary.
    const proof = landScenarios.find(scene => scene.id === 'GOAL-POST-LAND-CORE-59418-PROOF');
    if (!proof) return simWorldFailure('land-proof-missing', 'The landed proof for PR #59418 is missing');
    return proof.run(ctx);
  },
}];
