// The recorded fleet failure was the land scene itself: exercise its real receipt reader and land tick,
// including its independent literal check that the refusal names the second host.
import { simWorldScenarios as landScenes } from '../land/pregate-zero-step-not-measured.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-D13388C231C3D11B077C-24662-PROOF',
  title: 'Repeated unmeasured pregate names both servers',
  async run(ctx) {
    const scene = landScenes.find(s => s.id === 'PREGATE-ZERO-STEP-NOT-MEASURED');
    if (!scene) return simWorldFailure('land regression scene missing', 'land regression scene missing');
    return scene.run(ctx);
  },
}];
