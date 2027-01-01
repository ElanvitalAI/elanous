// Recovery proof: run the originally missing scene against this universe's fake devices.
import { simWorldScenarios as studioScenes } from '../nexus/studio-adds-actions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-19A97ACA5353219E93F1-19570-PROOF',
  title: 'Installed studio actions recovery proof',
  async run(ctx) {
    const scene = studioScenes.find(item => item.id === 'STUDIO-ADDS-ACTIONS');
    if (!scene) return simWorldFailure('Required nexus/STUDIO-ADDS-ACTIONS scene is missing');
    return scene.run(ctx);
  },
}];
