import { join } from 'node:path';
import { checkReceiptBatch } from '../../../land-graph/win-receipt-batch-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-81A63FA3-22475-1-REST-W1',
  title: 'Batch plans match individual plans across uncached commits',
  async run(ctx) {
    ctx.recorder.step('compare-100-real-commit-plans');
    const failure = checkReceiptBatch(join(ctx.universeRoot, 'repo'));
    return failure === '' ? { ok: true } : simWorldFailure('batch-regression', failure);
  },
}];
