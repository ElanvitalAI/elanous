import { expect, test } from 'bun:test';
import { CELL_SECURITY_MODEL, cellPromiseHash, cellReviewScope, type CellReviewScopeInput, type CellSecurityKind } from './cell-review-scope.js';
import type { GoalContract } from '../goal-contract/index.js';
const proof = { kind: 'sim', ref: 'judge/CELL-REVIEW-SCOPE', status: 'new' } as const;
const contract: GoalContract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Ordinary output stays readable. Another sentence.', security4: 'unknown', proof }],
  edges: [{ id: 'E1', case: 'Empty input is pinned.', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'The shipped command is read.', proof }] };
const securityKind: CellSecurityKind = { answer: 'none', quote: 'Ordinary output stays readable.', files: ['src/ordinary.ts'], model: CELL_SECURITY_MODEL,
  askedAt: '2026-12-24T00:00:00Z', promiseHash: cellPromiseHash(contract) };
const input: CellReviewScopeInput = { cell: 'A', contract, files: ['src/ordinary.ts'], source: 'judge', stage: 'read', securityKind, personRead: true };
test('the policy resolves the classifier route to the current model', () => {
  expect(CELL_SECURITY_MODEL).toBe('gpt-6.1-terra');
});
test('unknown is preparable, but only current terra none with a whole promise sentence and changed paths is readable', () => {
  expect(cellReviewScope({ ...input, stage: 'prepare', securityKind: undefined }).eligible).toBe(true);
  expect(cellReviewScope(input).eligible).toBe(true);
  for (const source of ['command', 'judge'] as const) {
    for (const answer of ['unknown', 'secret', 'authz', 'exec-approval', 'data-loss']) expect(cellReviewScope({ ...input, source, securityKind: { ...securityKind, answer } }).eligible).toBe(false);
    for (const key of Object.keys(securityKind)) {
      const incomplete: Record<string, unknown> = { ...securityKind }; delete incomplete[key];
      expect(cellReviewScope({ ...input, source, securityKind: incomplete }).eligible).toBe(false);
    }
    for (const change of [{ quote: 'Ordinary output' }, { quote: 'Never promised.' }, { files: [] }, { files: ['ordinary.ts'] }, { files: ['src/ordinary.ts', 'src/unlisted.ts'] }, { model: 'another-model' }, { askedAt: 'yesterday' }, { promiseHash: 'stale' }])
      expect(cellReviewScope({ ...input, source, securityKind: { ...securityKind, ...change } }).eligible).toBe(false);
  }
  for (const quote of ['Empty input is pinned.', 'The shipped command is read.']) expect(cellReviewScope({ ...input, securityKind: { ...securityKind, quote } }).eligible).toBe(true);
});
test('a declared kind cannot ask terra away, including a cell with another unknown row', () => {
  for (const security4 of ['secret', 'authz', 'exec-approval', 'data-loss'] as const) {
    const mixed = { ...contract, core: [...contract.core, { ...contract.core[0]!, id: 'C2', security4 }] };
    expect(cellReviewScope({ ...input, contract: mixed, stage: 'prepare' }).eligible).toBe(false);
  }
});

test('customer is read only in promise and done rows; money and deletion keep their exclusions', () => {
  const allNone = { ...contract, core: contract.core.map(r => ({ ...r, security4: 'none' as const })) };
  for (const source of ['command', 'judge'] as const) {
    const base = { ...input, source, contract: allNone, title: 'customer', body: '고객 must remain untouched', securityKind: undefined };
    const limits = { ...allNone, stop: ['customer 고객'], non_goals: ['customer'], prohibited: ['고객'], live_proof: [{ kind: 'none', what: 'customer' }], edges_none_reason: '고객' };
    expect(cellReviewScope({ ...base, contract: limits }).eligible).toBe(true);
    expect(cellReviewScope({ ...base, doneCriterion: 'Serve the customer.' }).eligible).toBe(false);
    for (const word of ['customer', '고객']) {
      expect(cellReviewScope({ ...base, contract: { ...allNone, core: [{ ...allNone.core[0]!, claim: word }] } }).eligible).toBe(false);
      expect(cellReviewScope({ ...base, contract: { ...allNone, edges: [{ ...allNone.edges[0]!, case: word }] } }).eligible).toBe(false);
      expect(cellReviewScope({ ...base, contract: { ...allNone, universe: [{ ...allNone.universe![0]!, event: word }] } }).eligible).toBe(false);
    }
    for (const word of ['money', 'payment', 'deletion', '삭제']) { const stopped = { ...allNone, stop: [word] }; expect(cellReviewScope({ ...base, contract: stopped }).eligible).toBe(false); }
  }
});

test('the existing security table and each door changed-file boundary remain closed', () => {
  const contractNone = { ...contract, core: contract.core.map(r => ({ ...r, security4: 'none' as const })) };
  for (const source of ['command', 'judge'] as const) for (const file of ['src/auth/login.ts', 'src/secret/read.ts', 'src/pty-shell/run.ts', 'src/wipe.ts', 'src/customer/data.ts', 'src/money/transfer.ts', 'src/deletion/remove.ts'])
    expect(cellReviewScope({ ...input, source, contract: contractNone, files: [file] }).eligible).toBe(false);
});

test('a person reads an unknown promise first, only after the classification is valid', () => {
  expect(cellReviewScope({ ...input, personRead: false }).reasons).toEqual(['a person reads this first']);
  expect(cellReviewScope({ ...input, personRead: undefined }).eligible).toBe(false);
  expect(cellReviewScope({ ...input, source: 'command', personRead: false }).eligible).toBe(true);
  expect(cellReviewScope({ ...input, stage: 'prepare', personRead: false }).eligible).toBe(true);
});

test('a done-only sentence is not a quoted contract promise', () => {
  const doneCriterion = 'This done-only sentence is not a contract promise.';
  const kind = { ...securityKind, quote: doneCriterion, promiseHash: cellPromiseHash(contract, doneCriterion) };
  expect(cellReviewScope({ ...input, doneCriterion, securityKind: kind }).eligible).toBe(false);
});
