import assert from 'node:assert/strict';
import { simWorldScenarios as landHoldProof } from '../land/goal-post-land-core-66512-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66695-PROOF',
  title: 'The land-hold repair survives a fresh origin parent and preserves the hold result',
  async run(ctx) {
    const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
    const outcome = await landHoldProof[0]!.run({
      ...ctx,
      recorder: {
        ...ctx.recorder,
        event(kind, data) {
          ctx.recorder.event(kind, data);
          events.push({ kind, data });
        },
      },
    });
    assert.deepEqual(outcome, { ok: true });
    const train = events.find(event => event.kind === 'land.train-honor-land-hold')?.data;
    assert.ok(train);
    assert.equal(train.heldLineKept, true);
    assert.equal(train.heldBoardedAfterUnholdSameHead, true);
    assert.deepEqual(train.boardedWhileHeld, [46493, 46494]);
    return { ok: true };
  },
}];
