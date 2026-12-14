import { expect, test } from 'bun:test';
import { goalContractOf } from '../kit/supply-refill/index.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { replayRepairContract } from '../ux-sim/sim-world/supervisors/contract-template-one-source.js';

test('repair preserves the original contract and its scenes', async () => {
  const result = await replayRepairContract();
  expect(result).toEqual({ ok: true });
});

test('DSP refill uses the cell-door test command and owes an edge scene', () => {
  const contract = goalContractOf({
    id: 'REFILL-PROOF', title: 'Reproduce the refill boundary', status: 'yellow',
  } as ChecklistItem, 'supervisors', 'src/org/contract-template-one-source.test.ts');
  expect(contract.core[0]?.proof).toEqual({
    kind: 'test', ref: 'src/org/contract-template-one-source.test.ts',
    status: 'exists', command: 'bun test src/org/contract-template-one-source.test.ts',
  });
  expect(contract.edges[0]?.proof).toEqual({
    kind: 'sim', ref: 'supervisors/REFILL-PROOF', status: 'new',
  });
});
