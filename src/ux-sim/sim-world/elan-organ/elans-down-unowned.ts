import { simWorldScenarios as supervisorScenarios } from '../supervisors/elans-down-unowned.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANS-DOWN-UNOWNED',
  title: 'Verify owned supervisor outages, bounded doctor ticks, and judge admission',
  async run(ctx) {
    for (const scenario of supervisorScenarios) {
      const result = await scenario.run(ctx);
      if (!result.ok) return { ...result, reason: `${scenario.id}: ${result.reason}` };
    }
    return { ok: true };
  },
}];
