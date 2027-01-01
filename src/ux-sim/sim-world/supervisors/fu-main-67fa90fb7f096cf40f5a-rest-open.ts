import { launchProofScene } from '../fleet/b9-launch-proof-reads-main.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-67FA90FB7F096CF40F5A-REST-OPEN',
  title: 'Batch launch checks the pinned main without changing the old checkout',
  async run(ctx) {
    const result = launchProofScene(ctx.universeRoot);
    ctx.recorder.event('batch-launch-pinned-main', result);
    return result;
  },
}];
