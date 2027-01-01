import { expect, test } from 'bun:test';
import { preflightBatchGoal } from './fleet-batch-preflight.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

const proof = { kind: 'sim' as const, ref: 'supervisors/JUDGE-BOOKKEEPING-IS-SOLVED-BY-ITSELF', status: 'new' as const };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'graph', status: 'exists' },
  core: [{ id: 'C1', claim: 'check address', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'ambiguous address', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'write a cell', proof }] };

test('fleet intake repairs a single row folder and refuses conflicting folders', () => {
  const result = preflightBatchGoal({ id: 'SYNTHETIC-CELL', goal: 'Synthetic cell', contract, deliverable: 'data' }, process.cwd());
  expect('value' in result.contract && result.contract.value.sim?.device).toBe('supervisors');
  const conflict = { ...contract, edges: [{ ...contract.edges[0]!, proof: { ...proof, ref: 'graph/OTHER' } }] };
  const refused = preflightBatchGoal({ id: 'SYNTHETIC-CELL', goal: 'Synthetic cell', contract: conflict, deliverable: 'data' }, process.cwd());
  expect(refused.contract).toEqual({ error: 'The proof rows name different scene folders.' });
});
