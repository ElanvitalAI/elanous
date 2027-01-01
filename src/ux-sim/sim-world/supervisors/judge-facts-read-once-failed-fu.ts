import { simWorldScenarios as original } from './judge-facts-own-change-once.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-READ-ONCE-FAILED-FU',
  title: 'Retry expired original after a failed read',
  async run(ctx) {
    return original[0]!.run(ctx);
  },
}];
