import { join } from 'node:path';
import { simWorldScenarios as council } from './GOAL-LAND-REPAIR-61705-PROOF.js';
import { simWorldScenarios as inventory } from './heal-fix-pr-inventory-below-target-2612301934.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64966-PROOF',
  title: 'Inventory wake hold does not suppress stale council recovery',
  async run(ctx) {
    const stale = await council[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'council') });
    if (!stale.ok) return stale;
    return inventory[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'inventory') });
  },
}];
