import { simWorldScenarios as butlerScenarios } from '../judging/butler-loop-v4.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the real tick scene: it signs a yellow cell, then checks the persisted
// KPI reports one history transition, rather than reading the host's board.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63168-PROOF',
  title: 'Butler tick reports its simulated checklist transition',
  async run(ctx) {
    const scenario = butlerScenarios.find(row => row.id === 'LOOP-V4-WAVE2-BUTLER-KPI');
    if (!scenario) throw new Error('Butler KPI scenario is missing');
    return scenario.run(ctx);
  },
}];
