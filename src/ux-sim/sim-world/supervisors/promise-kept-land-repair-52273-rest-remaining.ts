import { simWorldScenarios as retirement } from './LAND-REPAIR-52273-REST-REMAINING.js';
import { simWorldScenarios as parallel } from './LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING.js';
import { type SimWorldScenario } from '../types.js';

// The barrier is synthetic: it does not establish a real server's cycle time.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-LAND-REPAIR-52273-REST-REMAINING',
  title: 'Server healing runs concurrently and preserves retirement boundaries',
  async run(ctx) {
    const first = await retirement[0]!.run(ctx);
    if (!first.ok) return first;
    return parallel[0]!.run(ctx);
  },
}];
