import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as memo } from '../supervisors/GOAL-M5-UNION-UMBRELLA-0424-PROOF.js';
import { simWorldScenarios as canary } from '../supervisors/elan-canary-mission.js';
import { simWorldScenarios as quota } from '../supervisors/GOAL-M5-UNION-QUOTA-RESET-RESUME-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-UNION-UMBRELLA-0424',
  title: 'The umbrella, hint-free mission and quota recovery',
  async run(ctx) {
    for (const [name, scene] of [['memo', memo[0]], ['canary', canary[0]], ['quota', quota[0]]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      try {
        const result = await scene!.run({ ...ctx, universeRoot });
        if (!result.ok) return result;
      } catch (error) {
        return { ok: false, reason: `${name} proof failed`, diff: String(error) };
      }
    }
    return { ok: true };
  },
}];
