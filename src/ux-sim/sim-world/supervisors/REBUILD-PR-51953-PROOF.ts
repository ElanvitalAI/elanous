import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as two } from './B9-CORE-49846-2.js';
import { simWorldScenarios as three } from './B9-CORE-49846-3.js';
import { simWorldScenarios as four } from './B9-CORE-49846-4.js';
import { simWorldScenarios as five } from './B9-CORE-49846-5.js';
import { simWorldScenarios as six } from './B9-CORE-49846-6.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51953-PROOF',
  title: 'Completion and harvest outcomes remain accurate at their boundaries',
  async run(ctx) {
    const goal = { contract: { core: [{ id: 'C1', claim: 'Completion and harvest outcomes remain accurate' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven verified'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 not-done missing evidence'), 'REST: REMAINING — C1: Completion and harvest outcomes remain accurate (not-done: missing evidence)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven verified\nDONE_CONDITION C1 proven verified'), 'REST: REMAINING — C1: Completion and harvest outcomes remain accurate (not-measured: duplicate answers)');
    for (const scene of [...two, ...three, ...four, ...five, ...six]) {
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
