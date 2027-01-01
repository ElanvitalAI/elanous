import { strict as assert } from 'node:assert';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-05F143C0AD355BE84593-6461-PROOF',
  title: 'Unreadable repair PR is a launch refusal, not an unparsed receipt',
  async run(ctx) {
    const cases = [
      { name: 'pinned refusal', input: { state: 'refused', reason: 'harvest/receipt-unparsed', summary: 'spot launch refused: Error: repair target #60790: the PR could not be read' }, expected: { stage: 'S3', reason: 'launch/spot-refused', owner: 'TC' } },
      { name: 'genuine receipt failure', input: { state: 'refused', reason: 'harvest/receipt-unparsed', summary: 'worker failed before receipt' }, expected: { stage: 'S10', reason: 'harvest/receipt-unparsed', owner: 'GUARDIAN' } },
      { name: 'different repair failure', input: { state: 'refused', reason: 'harvest/receipt-unparsed', summary: 'spot launch refused: Error: repair target #60790: unsafe branch name' }, expected: { stage: 'S10', reason: 'harvest/receipt-unparsed', owner: 'GUARDIAN' } },
      { name: 'placement precedence', input: { state: 'refused', reason: 'harvest/receipt-unparsed', summary: 'SPOT-DIRECT-BATCH-NO-HARVEST spot launch refused: Error: repair target #60790: the PR could not be read' }, expected: { stage: 'S1', reason: 'place/spot-no-harvest', owner: 'OP' } },
      { name: 'unknown input', input: { state: 'failed', summary: '' }, expected: { stage: 'unclassified', reason: 'unclassified', owner: 'unclassified' } },
    ];
    for (const item of cases) {
      const actual = classifyCapsuleStage(item.input);
      ctx.recorder.event('classification', { name: item.name, input: item.input, actual });
      assert.deepEqual(actual, item.expected, item.name);
    }
    return { ok: true };
  },
}];
