import assert from 'node:assert/strict';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as mailScenes } from '../mail/GREEN-SIGN-ORDER-NO-DEDUPE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E25CEC0E8B73C8576950-REST-REMAINING',
  title: 'A green mail scene and its single condition answer stay green',
  async run(ctx) {
    try {
      const mail = await mailScenes[0]!.run(ctx);
      assert.deepEqual(mail, { ok: true }, 'the original mail scene must pass');
      const goal = { contract: { core: [{ id: 'C1', claim: 'mail/GREEN-SIGN-ORDER-NO-DEDUPE' }] } } as Pick<GoalRow, 'contract'>;
      assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven mail scene passed'), null);
      assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven mail scene passed\nDONE_CONDITION C1 proven mail scene passed'),
        'REST: REMAINING — C1: mail/GREEN-SIGN-ORDER-NO-DEDUPE (not-measured: duplicate answers)');
      assert.equal(conditionRest(goal, 'DONE_CONDITION C1 not-done mail scene failed'),
        'REST: REMAINING — C1: mail/GREEN-SIGN-ORDER-NO-DEDUPE (not-done: mail scene failed)');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`mail condition evidence: ${String(error)}`);
    }
  },
}];
