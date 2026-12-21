import type { SimWorldScenario } from '../types.js';
import { replayReclaim } from './GOAL-SPOT-RECLAIM-DETECT-LAG-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-RECLAIM-DEDUPE-LAG-PROOF',
  title: 'Repeated lease failures wake cloud confirmation inside one ledger keepalive',
  async run(ctx) {
    ctx.recorder.event('lease-reclaim-dedupe', await replayReclaim(ctx.universeRoot, true));
    return { ok: true };
  },
}];
