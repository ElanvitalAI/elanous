import { describe, expect, test } from 'bun:test';
import { conditionRest, evidenceCloseInstruction } from './harvest-outcomes.js';
import type { GoalRow } from './graph-nodes.js';

const goal: GoalRow = {
  id: 'CELL', why: 'sim', title: 'Cell', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'two conditions',
  route: 'goal', status: 'placed', attempts: 1, at: '2026-12-23T00:00:00Z', triedHosts: [], // 출처: 내부 문서 `UNION-SPEC` (a made-up goal row, no bound of the product)
  contract: { contract: 'goal-contract@1', goal: 'CELL', sim: { device: 'supervisors', status: 'exists' },
    core: [
      { id: 'D1', claim: 'first', security4: 'none', proof: { kind: 'test', ref: 'test/one', status: 'exists' } },
      { id: 'D2', claim: 'second', security4: 'none', proof: { kind: 'test', ref: 'test/two', status: 'exists' } },
    ], edges: [], universe: [] },
};

describe('condition receipts', () => {
  test('asks the body about each condition', () => {
    expect(evidenceCloseInstruction(goal)).toContain('DONE_CONDITION');
    expect(evidenceCloseInstruction(goal)).toContain('D2: second');
  });
  test('keeps not-done and not-measured with reasons; all proven clears the rest', () => {
    expect(conditionRest(goal, 'DONE_CONDITION D1 proven tested\nDONE_CONDITION D2 not-done scene missing')).toContain('D2: second (not-done: scene missing)');
    expect(conditionRest(goal, 'DONE_CONDITION D1 proven tested\nDONE_CONDITION D2 not-measured unavailable')).toContain('not-measured: unavailable');
    expect(conditionRest(goal, 'DONE_CONDITION D1 proven tested\nDONE_CONDITION D2 proven tested')).toBeNull();
    expect(conditionRest(goal, 'DONE_CONDITION D1 proven tested')).toContain('no valid answer');
    expect(conditionRest(goal, 'CHILD_RESULT CELL pr=1')).toBeNull();
    expect(conditionRest(goal, 'DONE_CONDITION D1 proven tested\nDONE_CONDITION D1 proven tested\nDONE_CONDITION D2 proven tested')).toContain('duplicate answers');
  });
});
