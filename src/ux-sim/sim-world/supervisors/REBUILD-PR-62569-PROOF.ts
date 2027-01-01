import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as promised } from './ops-value-reach-check-rest-remaining-rest-u1.js';
import { simWorldScenarios as boundaries } from './ops-value-reach-check-rest-remaining-rest-e1.js';
import { simWorldScenarios as unregistered } from './ops-value-reach-check-rest-remaining-rest-u1-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62569-PROOF',
  title: 'Operating value reach promise and boundaries',
  async run(ctx) {
    for (const [name, scenarios] of [['promise', promised], ['boundaries', boundaries], ['unregistered', unregistered]] as const) {
      const scenario = scenarios[0];
      if (!scenario) return { ok: false, diff: `missing ${name} scenario` };
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
      ctx.recorder.event('reach-proof-part', { name, scenario: scenario.id });
    }
    return { ok: true };
  },
}];
