import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as standbyScenarios } from '../ops/dr-standby-unit-prod-universe-config.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG',
  'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG-EDGES',
  'DR-STANDBY-UNIT-PROD-UNIVERSE-CONFIG-EVENT',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-46208-PROOF',
  title: 'Standby promotion preserves and installs the redacted configuration',
  async run(ctx) {
    for (const [index, id] of cases.entries()) {
      const scenario = standbyScenarios.find(item => item.id === id);
      if (!scenario) return { ok: false, diff: `missing standby scenario ${id}` };
      const universeRoot = join(ctx.universeRoot, `case-${index}`);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      ctx.recorder.event('land.standby-config-case', { id, ok: result.ok });
      if (!result.ok) return { ok: false, diff: `${id}: ${result.diff ?? 'failed'}` };
    }
    return { ok: true };
  },
}];
