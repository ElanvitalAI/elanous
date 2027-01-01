import { simWorldScenarios as overlapScenes } from './mission-run-one-per-goal-rest-overlap-reason.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61706-PROOF',
  title: 'Mission overlap uses isolated state without losing its provenance',
  async run(ctx) {
    const scene = overlapScenes.find(item => item.id === 'MISSION-RUN-ONE-PER-GOAL-REST-OVERLAP-REASON');
    if (!scene) return { ok: false, diff: 'Mission overlap scene missing' };
    const previous = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    try {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
      if (process.env.ELANOUS_STATE_DIR_SOURCE !== 'derived') {
        return { ok: false, diff: 'Mission overlap scene did not restore the original state provenance' };
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = previous;
    }
  },
}];
