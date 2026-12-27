import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as backupScenarios } from './backup-t2-waits-for-lock.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8F4979A8706489DDDB72-PROOF',
  title: 'The stopped backup recovery owner remains protected',
  async run(ctx) {
    const recorded = backupScenarios.find(scene => scene.id === 'GOAL-LAND-REPAIR-51573-PROOF');
    if (!recorded) return { ok: false, diff: 'recorded backup scenario missing' };
    return recorded.run(ctx);
  },
}];
