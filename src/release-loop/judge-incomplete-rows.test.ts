import { expect, test } from 'bun:test';
import { judgeCellInput, type ChecklistItem } from './checklist.js';

 test('the judge waits when a contract lacks its edge or event', () => {
  const proof = { kind: 'sim', ref: 'land/EXAMPLE', status: 'new' } as const;
  const base = { id: 'EXAMPLE', title: 'Example', status: 'yellow', updatedAt: '', updatedBy: 'test', contract: {
    contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Example works', security4: 'none', proof }], edges: [],
  } } as ChecklistItem;
  expect(judgeCellInput(base).noRows).toBe(true);
  const edge = { id: 'E1', case: 'Example fails safely', expect: 'pinned', proof } as const;
  expect(judgeCellInput({ ...base, contract: { ...base.contract!, edges: [edge] } }).noRows).toBe(true);
  expect(judgeCellInput({ ...base, contract: { ...base.contract!, edges: [edge], universe: [{ id: 'U1', universe: 'test', event: 'Example runs', proof }] } }).noRows).toBeUndefined();
});
