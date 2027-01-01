import { join } from 'node:path';
import { simWorldScenarios as ownership } from './case-repair-4c55897e-6576-1-rest-c1.js';
import { simWorldScenarios as informational } from './case-repair-4c55897e-6576-1-rest-w2.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61393-PROOF',
  title: 'OP ownership and informational sensor SLA coexist',
  async run(ctx) {
    const first = await ownership[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'ownership') });
    if (!first.ok) return first;
    return informational[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'informational') });
  },
}];
