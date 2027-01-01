import assert from 'node:assert/strict';
import { join } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as existing } from './GOAL-PREPARE-REMOTE-KEEP-FAIL-LOG-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-5CD88B3B09CBF7433C0E-REST-REMAINING',
  title: 'Failure logs survive cleanup and retries; duplicate answers are not proof',
  async run(ctx) {
    const proof = existing.find(scene => scene.id === 'GOAL-PREPARE-REMOTE-KEEP-FAIL-LOG-PROOF');
    assert.ok(proof, 'Existing failure-log proof must remain available');
    const result = await proof.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'existing-proof') });
    if (!result.ok) return result;

    const goal = { contract: { core: [{ id: 'C1', claim: 'Failure logs survive cleanup and retries' }] } } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: Failure logs survive cleanup and retries (not-measured: duplicate answers)');
    assert.equal(conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: Failure logs survive cleanup and retries (not-measured: no valid answer)');
    ctx.recorder.event('failure-log-remaining', { existingProof: 'passed', duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];
