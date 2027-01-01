import { simWorldScenarios as repairScenarios } from './GOAL-LAND-REPAIR-61810-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Proof scene for PR #61810: exercises the 503 read-recovery contract and edge boundaries.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61810-PROOF',
  title: '503 read recovery and edge boundaries remain pinned',
  async run(ctx) {
    const proof = repairScenarios.find(scene => scene.id === 'GOAL-LAND-REPAIR-61810-PROOF');
    if (!proof) return simWorldFailure('land-repair-proof-missing', 'GOAL-LAND-REPAIR-61810-PROOF is missing');
    return proof.run(ctx);
  },
}];
