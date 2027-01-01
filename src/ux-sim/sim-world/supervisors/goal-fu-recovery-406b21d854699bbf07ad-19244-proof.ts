// Replays both product paths named in the fleet outcome record.
import { simWorldScenarios as supply } from './supply-kpi-pickable-per-idle.js';
import { simWorldScenarios as harvest } from '../fleet/CAPSULE-HARVEST-OUTCOME-ROW-REPAIR.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-406B21D854699BBF07AD-19244-PROOF',
  title: 'Supply KPI and capsule harvest regression paths',
  async run(ctx) {
    const first = await supply[0]!.run(ctx);
    const second = await harvest[0]!.run(ctx);
    const checks = { supply: first.ok === true, harvest: second.ok === true };
    ctx.recorder.event('recovery-paths', { checks, first, second });
    if (!checks.supply || !checks.harvest) return { ok: false as const, diff: `supply=${checks.supply} harvest=${checks.harvest}` };
    return { ok: true as const };
  },
}];
