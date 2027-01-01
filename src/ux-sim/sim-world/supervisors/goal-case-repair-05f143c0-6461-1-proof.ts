import { strict as assert } from 'node:assert';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-05F143C0-6461-1-PROOF',
  title: 'Unreadable repair PR is a spot launch refusal',
  async run(ctx) {
    const state = 'refused';
    const repair = classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'spot launch refused: Error: repair target #60790: the PR could not be read' });
    ctx.recorder.event('repair-refusal', repair);
    assert.deepEqual(repair, { stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' }, 'unreadable repair target is a launch refusal');
    assert.deepEqual(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'worker failed before receipt' }),
      { stage: 'S10', reason: 'harvest/receipt-unparsed', owner: 'GUARDIAN' }, 'genuine receipt failure remains harvest');
    assert.deepEqual(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'spot launch refused: Error: repair target #60790: unsafe branch name' }),
      { stage: 'S10', reason: 'harvest/receipt-unparsed', owner: 'GUARDIAN' }, 'other repair errors are not broadened');
    assert.deepEqual(classifyCapsuleStage({ state, reason: 'pr/head-mismatch', summary: 'spot launch refused: Error: head-mismatch' }),
      { stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' }, 'existing refusal precedence remains');
    assert.deepEqual(classifyCapsuleStage({ state, reason: 'harvest/receipt-unparsed', summary: 'SPOT-DIRECT-BATCH-NO-HARVEST spot launch refused: Error: repair target #60790: the PR could not be read' }),
      { stage: 'S1', reason: 'place/spot-no-harvest', owner: 'OP' }, 'placement refusal retains precedence');
    return { ok: true };
  },
}];
