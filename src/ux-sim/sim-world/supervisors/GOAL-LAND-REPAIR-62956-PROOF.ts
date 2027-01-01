import { simWorldScenarios as partial } from '../fleet/six-ways-a-handover-keeps-what-is-done.js';
import { simWorldScenarios as returning } from '../fleet/six-ways-a-handover-may-come-back.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62956-PROOF', title: 'Handoffs preserve work and detect circles',
  async run(ctx) {
    const first = await partial[0]!.run(ctx);
    if (!first.ok) return first;
    const second = await returning[0]!.run(ctx);
    if (!second.ok) return second;
    return { ok: true };
  },
}];
