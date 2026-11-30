import { expect, test } from 'bun:test';
import { lintDirectiveObligations } from '../kit/restriction-policy/crown-obligation-lint.js';
const now = new Date('2026-11-25T08:00:00Z');
const laterIso = new Date(now.getTime() + 60 * 60_000).toISOString();
const rule = { id: 'R-1', issuer: 'OP', reason: 'test', scope: 'cell:C-1', expires: laterIso };
const card = { id: 'D1', source: 'directive:1', revision: '1', scope: 'cell:C-1', quote: 'do it', expiresAt: laterIso };
const obligation = { action: 'assign', cell: 'C-1', completionCriterion: 'assigned' };
const run = (c: unknown) => lintDirectiveObligations(JSON.stringify(c), [rule], now);
test('explicit sourced obligation conflicts with active policy', () => {
  expect(run({ ...card, requiredExecutions: [obligation] })[0]).toMatchObject({ verdict: 'conflict', cardId: 'D1', revision: '1', action: 'assign', completionCriterion: 'assigned' });
});
test('scope must actually cover the obligation target', () => {
  expect(run({ ...card, scope: 'cell:C-2', requiredExecutions: [obligation] })[0].verdict).toBe('unknown');
  expect(run({ ...card, scope: 'all work', requiredExecutions: [obligation] })[0].verdict).toBe('unknown');
  expect(run({ ...card, scope: 'hand:HAND-01', requiredExecutions: [obligation] })[0].verdict).toBe('unknown');
  expect(run({ ...card, scope: 'cell:*', requiredExecutions: [obligation] })[0].verdict).toBe('conflict');
});
test('only and actions are not execution obligations', () => {
  expect(run({ ...card, only: ['C-1'], actions: ['assign'] })[0].verdict).toBe('unknown');
});
test('incomplete provenance or completion criterion is unknown', () => {
  expect(run({ ...card, revision: '', obligations: [obligation] })[0].verdict).toBe('unknown');
  expect(run({ ...card, obligations: [{ action: 'assign', cell: 'C-1' }] })[0].verdict).toBe('unknown');
});
test('evidence requirements require an explicit execution kind', () => {
  expect(run({ ...card, evidenceRequirements: [obligation] })[0].verdict).toBe('unknown');
  expect(run({ ...card, evidenceRequirements: [{ ...obligation, kind: 'execution' }] })[0].verdict).toBe('conflict');
});
test('unreadable records and no active obligations are unknown', () => {
  expect(lintDirectiveObligations('{broken', [rule], now)[0].verdict).toBe('unknown');
  expect(lintDirectiveObligations('', [rule], now)[0].verdict).toBe('unknown');
});
