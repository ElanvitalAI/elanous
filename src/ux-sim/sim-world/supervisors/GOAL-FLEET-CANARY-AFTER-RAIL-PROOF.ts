import { join } from 'node:path';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', title: 'Verified rail installs gate board placement through remote fleet canaries',
  async run(ctx) {
    for (const mode of ['spot','wrong','open','fault','short'] as const)
      ctx.recorder.event(mode,{ rows: await canaryScene(join(ctx.universeRoot,mode),mode) });
    return { ok: true };
  },
}];
