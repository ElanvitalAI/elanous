import { runRepairLandingProof } from './GOAL-POST-LAND-CORE-45695-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-REBUILD-GOES-TO-THE-FLEET',
  title: 'Repair CLI closes on verified sweep evidence without a fleet landing',
  async run(ctx) {
    const result = await runRepairLandingProof(ctx.universeRoot);
    ctx.recorder.event('repair-lane.sweep-landing', result);
    return result.checked && result.open && result.noticed && result.once && result.closed
      ? { ok: true }
      : { ok: false, reason: 'repair CLI did not verify and close using sweep evidence', diff: JSON.stringify(result) };
  },
}];
