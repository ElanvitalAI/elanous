import assert from 'node:assert/strict';
import { join } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as existing } from './GOAL-LAND-REPAIR-50856-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3D069FC3EBE53C04F1E1-REST-REMAINING',
  title: 'Current-head receipt proof survives and duplicate condition answers are not proof',
  async run(ctx) {
    const proof = existing.find(scene => scene.id === 'GOAL-LAND-REPAIR-50856-PROOF');
    assert.ok(proof);
    const result = await proof.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'existing-proof') });
    if (!result.ok) return result;

    const goal = { contract: { core: [{ id: 'C1', claim: 'Windows office and train admission require a current-head receipt' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: Windows office and train admission require a current-head receipt (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: Windows office and train admission require a current-head receipt (not-measured: no valid answer)');
    ctx.recorder.event('fu-main-3d069', { existingProof: 'passed', duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
