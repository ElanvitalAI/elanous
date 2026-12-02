import { expect, test } from 'bun:test';
import {
  childHarnessArgv,
  childHarnessEndState,
  childHarnessReplyIsInterim,
  continueChildHarness,
  parseChildHarnessTurn,
} from './child-harness-continue.js';

const POLICY = {
  continueCap: 2,
  argv: ['eln', 'agent', '--json', '{goal}'],
};

test('an interim reply (tool cap, mid-report) is not an end', () => {
  expect(childHarnessReplyIsInterim('도구 호출 상한에 닿아 여기서 멈춥니다')).toBe(true);
  expect(childHarnessReplyIsInterim('중간 보고 — 다음 턴에 이어서')).toBe(true);
  expect(childHarnessReplyIsInterim('')).toBe(true);
  expect(childHarnessReplyIsInterim('PR opened and tests passed')).toBe(false);
});

test('the end line is explicit: done, blocked, or budget', () => {
  expect(childHarnessEndState('work\nCHILD_HARNESS_END done PR 1')).toBe('done');
  expect(childHarnessEndState('CHILD_HARNESS_END blocked waiting on JUD')).toBe('blocked');
  expect(childHarnessEndState('CHILD_HARNESS_END budget cap')).toBe('budget');
  expect(childHarnessEndState('still going')).toBeNull();
});

test('parse keeps sessionId from the eln agent --json line', () => {
  const turn = parseChildHarnessTurn('noise\n{"sessionId":"abc","reply":"중간 보고"}\n', 0);
  expect(turn.sessionId).toBe('abc');
  expect(turn.reply).toBe('중간 보고');
});

test('later turns pin --session so it is the same session', () => {
  expect(childHarnessArgv(POLICY.argv, 'do the cell', null)).toEqual(['eln', 'agent', '--json', 'do the cell']);
  expect(childHarnessArgv(POLICY.argv, 'continue', 'abc')).toEqual([
    'eln', 'agent', '--session', 'abc', '--json', 'continue',
  ]);
});

test('CH-2 shape: first turn is an interim report, the same session continues to done', async () => {
  const argvSeen: string[][] = [];
  const result = await continueChildHarness({
    goal: 'finish the cell',
    policy: POLICY,
    run: async (argv) => {
      argvSeen.push([...argv]);
      if (argvSeen.length === 1) {
        return { out: '{"sessionId":"s1","reply":"중간 보고로 답 종료"}\n', exitCode: 0 };
      }
      return { out: '{"sessionId":"s1","reply":"CHILD_HARNESS_END done cell closed"}\n', exitCode: 0 };
    },
  });
  expect(result.state).toBe('done');
  expect(result.turns).toBe(2);
  expect(result.sessionId).toBe('s1');
  expect(argvSeen[1]?.includes('--session')).toBe(true);
  expect(argvSeen[1]?.includes('s1')).toBe(true);
});

test('cap spent while still interim ends as budget, not a silent stop', async () => {
  const result = await continueChildHarness({
    goal: 'never finishes',
    policy: { continueCap: 1, argv: POLICY.argv },
    run: async () => ({ out: '{"sessionId":"s2","reply":"도구 호출 상한"}\n', exitCode: 0 }),
  });
  expect(result.state).toBe('budget');
  expect(result.turns).toBe(2);
  expect(result.reason).toContain('cap');
});

test('a blocked end line stops the loop', async () => {
  const result = await continueChildHarness({
    goal: 'blocked cell',
    policy: POLICY,
    run: async () => ({ out: '{"sessionId":"s3","reply":"CHILD_HARNESS_END blocked owner is JUD"}\n', exitCode: 0 }),
  });
  expect(result.state).toBe('blocked');
  expect(result.turns).toBe(1);
});

test('continueCap 0 is one shot — an interim reply becomes budget', async () => {
  let calls = 0;
  const result = await continueChildHarness({
    goal: 'one shot',
    policy: { continueCap: 0, argv: POLICY.argv },
    run: async () => {
      calls += 1;
      return { out: '{"sessionId":"s4","reply":"중간 보고"}\n', exitCode: 0 };
    },
  });
  expect(calls).toBe(1);
  expect(result.state).toBe('budget');
});
