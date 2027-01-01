import { simWorldScenarios as facts } from '../desktop/live-eyes-keeps-the-facts.js';
import { simWorldScenarios as pause } from '../desktop/live-eyes-waits-for-a-pause.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63359-PROOF',
  title: 'Confirmed live work survives alongside results that wait for quiet',
  async run(ctx) {
    const kept = await facts[0]!.run(ctx);
    if (!kept.ok) return kept;
    return pause[0]!.run(ctx);
  },
}];
