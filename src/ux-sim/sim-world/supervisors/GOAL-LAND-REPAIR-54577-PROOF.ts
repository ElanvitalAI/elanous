import { simWorldScenarios as shareScenes } from './LAND-CHECK-SERVERS-FOLLOW-SHARE.js';
import { run as receipts } from './RECEIPTS-KEEP-A-SERVER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54577-PROOF',
  title: 'Landing share and receipt server allocation both work',
  async run(ctx) {
    const first = await shareScenes[0]!.run(ctx);
    if (!first.ok) return first;
    return receipts(ctx);
  },
}];
