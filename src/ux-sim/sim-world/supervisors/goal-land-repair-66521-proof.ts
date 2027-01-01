import { exerciseHarvestFeedback } from './goal-case-repair-bcfbdfd7-15758-1-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66521-PROOF',
  title: 'Capsule hook preserves review diagnostics on refusal',
  async run(ctx) {
    exerciseHarvestFeedback(ctx.universeRoot);
    return { ok: true };
  },
}];
