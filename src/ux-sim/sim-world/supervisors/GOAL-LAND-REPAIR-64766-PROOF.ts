import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as idle } from '../fleet/IDLE-SEAT-BRANCH-REPAIRED.js';
import { simWorldScenarios as red } from '../fleet/RED-ON-NEW-HEAD-STARTS-LIGHT.js';
import { simWorldScenarios as reads } from './LIGHT-REPAIR-READS-GITHUB-ONCE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64766-PROOF',
  title: 'Repair placement and shared Git reads remain correct together',
  async run(ctx) {
    for (const [name, scenario] of [['idle', idle[0]!], ['red', red[0]!], ['reads', reads[0]!]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
