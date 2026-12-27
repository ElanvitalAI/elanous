import { loadRepairOwnerPolicy, repairGoalRow } from '../../../land-graph/review-reject-owner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-LAND-GRAPH-3',
  title: 'Repair proof names the dedicated repair scene',
  async run(ctx) {
    const unrelatedTest = 'src/unrelated.test.ts';
    const row = repairGoalRow({ pr: 123, head: 'a'.repeat(40), failAt: null,
      reasons: ['Core defects block the landing', 'core: the receipt is lost on retry'],
      info: { number: 123, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'fix retry', author: 'sim', headRef: 'fleet/retry', files: [unrelatedTest, 'src/retry.ts', 'src/retry.test.ts'] },
    }, loadRepairOwnerPolicy());
    if (row.files[0] !== unrelatedTest) return simWorldFailure('fixture-not-unrelated-first', JSON.stringify(row.files));
    const expected = { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-123-PROOF', status: 'new' };
    const observed = row.contract.core[0]?.proof;
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure('wrong-repair-proof', JSON.stringify({ expected, observed }));
    if (!row.goal.includes('Create and run the planned scene supervisors/GOAL-LAND-REPAIR-123-PROOF to prove the repair. It must turn green.')) return simWorldFailure('missing-proof-instruction', row.goal);
    ctx.recorder.event('repair-proof:ok', { expected, observed });
    return { ok: true };
  },
}];
