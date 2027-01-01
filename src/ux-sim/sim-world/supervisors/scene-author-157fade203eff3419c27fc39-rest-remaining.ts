// Run the existing entry point, including its original variants and same-ledger transition.
import { simWorldScenarios as original } from './GRAPH-CANARY-PICKS-WHAT-CAN-START.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-157FADE203EFF3419C27FC39-REST-REMAINING',
  title: 'Two consecutive seat misses in one ledger yield to another pick',
  async run(ctx) {
    const result = await original[0]!.run(ctx);
    ctx.recorder.event('existing-entry-point', { result });
    return result;
  },
}];
