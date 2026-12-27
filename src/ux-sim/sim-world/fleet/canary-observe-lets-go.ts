import type { SimWorldScenario } from '../types.js';
import { preflightWalk, harvestWalk } from './canary-observe-lets-go-walk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-OBSERVE-LETS-GO',
  title: 'Observing canaries do not block the next installation',
  async run(ctx) {
    await preflightWalk(ctx.universeRoot, false);
    await preflightWalk(ctx.universeRoot, true);
    await harvestWalk(ctx.universeRoot);
    return { ok: true };
  },
}];
