import { join } from 'node:path';
import { simWorldScenarios as supply } from './supply-kpi-pickable-per-idle.js';
import { simWorldScenarios as harvest } from '../fleet/CAPSULE-HARVEST-OUTCOME-ROW-REPAIR.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-15234456D19399F9AA0A-17930-PROOF',
  title: 'Supply KPI and capsule harvest regressions remain green together',
  async run(ctx) {
    for (const [name, scene] of [['supply', supply[0]!], ['harvest', harvest[0]!]] as const) {
      const result = await scene.run({ ...ctx, scenarioId: scene.id, universeRoot: join(ctx.universeRoot, name) });
      ctx.recorder.event('recovery-regression', { name, ok: result.ok });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
