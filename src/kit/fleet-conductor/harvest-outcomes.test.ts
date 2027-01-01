import { describe, expect, test } from 'bun:test';
import { conditionRest, evidenceCloseInstruction, failureLine } from './harvest-outcomes.js';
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

// Source: 12-30, 39 of 92 failure records without a cause were a body's last sentence.
describe('A-FAILURE-SAYS-WHAT-FAILED', () => {
  const line = (reason: string, asked?: string) => failureLine({ goal: 'CELL', reason }, asked);
  test('a split or a green test is no failure', () => {
    expect(line('decompose CELL: split into 3 pieces → HQ writes and places them')).toBeNull();
    expect(line(`CHILD_RESULT CELL pr=none test-green ${'a'.repeat(40)} 6 pass 0 fail`)).toBeNull();
    expect(line(`CHILD_RESULT CELL pr=none test-green ${'a'.repeat(40)} 0 pass 0 fail`)).not.toBeNull();
  });
  test('a repair naming a valid cause elsewhere is no failure, while broken, empty, or unknown lines remain failures', () => {
    expect(line('incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · nothing to ship · turns 2 · last reply: CHILD_RESULT LAND-REPAIR-63567 pr=63567 head=4be062a79377 tests=36/3 cause elsewhere: src/land-graph/win-receipt-runner.test.ts, fake carrier lacks census and memory-watch responses')).toBeNull();
    expect(line('')).toBe('Failure without detail');
    expect(line('unknown')).toBe('unknown');
    expect(line('incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · last reply: CHILD_RESULT LAND-REPAIR-99999 pr=99999 head=4be062a79377 cause elsewhere: ../outside.ts, bad path')).not.toBeNull();
  });
  test('a failed check stands first, with its error', () => {
    expect(line('incomplete blocked · terminal gate-failed (failed) · turns 1 · session s · last reply: graph gate-failed · engine graph · gate failed · failed check: src/a.test.ts > it works — error: expected 1'))
      .toBe('The check of CELL failed: src/a.test.ts > it works — error: expected 1');
  });
  test('a failed check is not hidden by a named cause elsewhere', () => {
    expect(line('incomplete blocked · failed check: src/a.test.ts > it works — error: expected 1 · turns 1 · last reply: CHILD_RESULT LAND-REPAIR-99999 pr=99999 cause elsewhere: src/b.ts, a separate defect'))
      .toBe('The check of CELL failed: src/a.test.ts > it works — error: expected 1');
  });
  test('a body that changed nothing says what it was asked for and what its last tool said', () => {
    const none = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed · last tool run_shell bun test ./src/a.test.ts → 6 pass (all)) · nothing to ship · turns 5';
    expect(line(none, 'The page\nshows the error')).toBe('CELL changed nothing · asked for: The page shows the error · last tool run_shell bun test ./src/a.test.ts → 6 pass (all)');
    expect(line('incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed)')).not.toContain('did not come back');
  });
  test('a no-artifact outcome retains the child decision blocker without inventing a tool failure', () => {
    const reason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · nothing to ship · turns 5 · session b71e835d-882f-46f4-ad58-238d1ce55227 · last reply: CHILD_RESULT LAND-REPAIR-62029 pr=62029 head=0a84b27962c9 tests=10/1 scope or contract decision required';
    const result = line(reason, 'Repair the landing');
    expect(result).toContain('asked for: Repair the landing');
    expect(result).toContain('last reply: CHILD_RESULT LAND-REPAIR-62029 pr=62029 head=0a84b27962c9 tests=10/1 scope or contract decision required');
    expect(result).not.toContain('did not come back');
  });
  test('any other end keeps its words', () => { expect(line('HQ ship refused: x')).toBe('HQ ship refused: x'); });
  test('leading started-from capsule prefix lines are stripped before recording the failure line', () => {
    const sha = 'e5cdf273755fc72c75b61ecb4efc6637560a5b25';
    expect(line(`started-from=${sha}\n**Partially repaired; the two reported failures remain reproducible with the older gate base.**\nBODY_RATCHETS red: test/a.test.ts`)?.split('\n')[0])
      .toBe('**Partially repaired; the two reported failures remain reproducible with the older gate base.**');
    expect(line(`started-from=${sha}`)).toBe('Failure without detail');
    expect(line(`started-from=${sha}\n\n   \nBODY_RATCHETS red: test/a.test.ts`)).toBe('BODY_RATCHETS red: test/a.test.ts');
    expect(line(`started-from=${sha}\nCHILD_RESULT CELL pr=none test-green ${'a'.repeat(40)} 6 pass 0 fail`)).toBeNull();
  });
});
