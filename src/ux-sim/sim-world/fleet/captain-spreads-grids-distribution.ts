import { runCaptainSpreadsGridsDistribution } from '../browser/captain-spreads-grids-distribution.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-SPREADS-GRIDS-DISTRIBUTION',
  title: 'Four bodies across two servers return one accepted result with serialized conflicting writers',
  async run(ctx) {
    const result = await runCaptainSpreadsGridsDistribution(ctx);
    if (!result.ok) return result;
    return { ok: true as const };
  },
}];
