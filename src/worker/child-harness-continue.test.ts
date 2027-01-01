import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  childHarnessArgv,
  childHarnessContinueCap,
  loadChildHarnessContinueSettings,
  parseChildHarnessBudget,
  parseChildHarnessContinueSettings,
  childHarnessEndState,
  childHarnessReplyIsInterim,
  childResultWithoutPr,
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

test('a stop during a turn ends it before asking about rows', async () => {
  let stopped = false, turns = 0, checked = 0;
  const result = await continueChildHarness({ goal: 'goal', policy: { continueCap: 3, argv: ['{goal}'] }, stopped: () => stopped ? 'wall clock' : null,
    run: async () => { turns++; stopped = true; return { out: JSON.stringify({ sessionId: 's', result: 'CHILD_HARNESS_END done' }), exitCode: 0 }; },
    rejectDone: () => { checked++; return 'C1 red'; } });
  expect(result.state).toBe('blocked'); expect(result.reason).toContain('wall clock'); expect(turns).toBe(1); expect(checked).toBe(0);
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

test('asynchronous done check is awaited before continuing the same session', async () => {
  const calls: string[][] = [];
  let checks = 0;
  const result = await continueChildHarness({ goal: 'cell', policy: POLICY,
    rejectDone: async () => ++checks === 1 ? 'C1 is red' : null,
    run: async argv => { calls.push([...argv]); return { exitCode: 0, out: JSON.stringify({ sessionId: 's', reply: 'CHILD_HARNESS_END done' }) }; },
  });
  expect(result.state).toBe('done');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain('s');
});

test('the done check is told whether one more continuation is left: with none it must not ask', async () => {
  const told: boolean[] = [];
  const result = await continueChildHarness({ goal: 'cell', policy: { ...POLICY, continueCap: 1 },
    rejectDone: async (_reply, more) => { told.push(more?.open === true); return more?.open ? 'one thing is open' : null; },
    run: async () => ({ exitCode: 0, out: JSON.stringify({ sessionId: 's', reply: 'CHILD_HARNESS_END done' }) }),
  });
  expect(told).toEqual([true, false]);
  expect(result.state).toBe('done');
  expect(result.turns).toBe(2);
});

test('an implicit done is checked for open rows before accepting it', async () => {
  const calls: string[][] = [];
  let checks = 0;
  const result = await continueChildHarness({ goal: 'cell', policy: POLICY,
    rejectDone: async () => ++checks === 1 ? 'C1 red' : null,
    run: async argv => { calls.push([...argv]); return { exitCode: 0, out: JSON.stringify({ sessionId: 's', reply: 'work finished' }) }; },
  });
  expect(result.state).toBe('done');
  expect(checks).toBe(2);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain('s');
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

test('tool budget exhaustion followed by blocked continues the same session', async () => {
  const calls: string[][] = [];
  const result = await continueChildHarness({
    goal: 'finish the cell',
    policy: POLICY,
    run: async (argv) => {
      calls.push([...argv]);
      const reply = calls.length === 1
        ? '도구 사용 예산 소진으로 도구 호출 중단\nCHILD_HARNESS_END blocked 도구 사용 예산 소진'
        : 'CHILD_HARNESS_END done PR opened';
      return { out: JSON.stringify({ sessionId: 'toolcap-session', reply }), exitCode: 0 };
    },
  });
  expect(result.state).toBe('done');
  expect(result.turns).toBe(2);
  expect(calls[1]).toEqual(['eln', 'agent', '--session', 'toolcap-session', '--json',
    'finish the cell\n\ndone-when is not met. Continue the SAME session. When you finish, end with exactly one line: CHILD_HARNESS_END done <one line>. If you are blocked, end with: CHILD_HARNESS_END blocked <one line>. Do not end with an interim report.']);
});

test('the words two bodies used for a spent tool allowance on 12-23 continue the session, and a missing file does not', async () => {
  const turnsFor = async (reason: string) => {
    let calls = 0;
    await continueChildHarness({ goal: 'finish the cell', policy: POLICY, run: async () => ({ exitCode: 0,
      out: JSON.stringify({ sessionId: 's', reply: ++calls === 1 ? `CHILD_HARNESS_END blocked ${reason}` : 'CHILD_HARNESS_END done tests passed' }) }) });
    return calls;
  };
  expect(await turnsFor('도구 호출 한도로 필수 게이트 재실행·최종 5-seed 증거·커밋을 완료하지 못했습니다.')).toBe(2);
  expect(await turnsFor('핵심 테스트는 통과했지만, 도구 호출 한도에 도달해 code-deliverable.json을 작성하지 못했습니다.')).toBe(2);
  expect(await turnsFor('I ran out of tool calls before the commit')).toBe(2);
  expect(await turnsFor('the table lives on another machine, and no tool here can read it')).toBe(1);
});

test('a reached tool limit in the blocked reason continues the same session', async () => {
  const calls: string[][] = [];
  const result = await continueChildHarness({
    goal: 'finish the cell', policy: POLICY,
    run: async (argv) => {
      calls.push([...argv]);
      const reply = calls.length === 1
        ? 'CHILD_HARNESS_END blocked this seat turn reached its tool limit (100 tools)'
        : 'CHILD_HARNESS_END done tests passed';
      return { out: JSON.stringify({ sessionId: 'seat-session', reply }), exitCode: 0 };
    },
  });
  expect(result.state).toBe('done');
  expect(result.turns).toBe(2);
  expect(calls[1]?.slice(0, 5)).toEqual(['eln', 'agent', '--session', 'seat-session', '--json']);
});

test('tool-cap blocked still respects the continue cap and missing session', async () => {
  const reply = 'CHILD_HARNESS_END blocked 도구 호출 중단';
  const capped = await continueChildHarness({
    goal: 'cell', policy: { continueCap: 0, argv: POLICY.argv },
    run: async () => ({ out: JSON.stringify({ sessionId: 's', reply }), exitCode: 0 }),
  });
  expect(capped.state).toBe('budget');
  expect(capped.turns).toBe(1);
  const lost = await continueChildHarness({
    goal: 'cell', policy: POLICY,
    run: async () => ({ out: JSON.stringify({ reply }), exitCode: 0 }),
  });
  expect(lost.state).toBe('budget');
  expect(lost.reason).toBe('session lost — no session id to continue');
});

test('a historical tool cap does not override a different blocker', async () => {
  const result = await continueChildHarness({
    goal: 'cell', policy: POLICY,
    run: async () => ({ out: JSON.stringify({ sessionId: 's', reply: 'Earlier: 도구 사용 예산 소진\nCHILD_HARNESS_END blocked waiting for owner approval' }), exitCode: 0 }),
  });
  expect(result.state).toBe('blocked');
  expect(result.turns).toBe(1);
  expect(result.reason).toBe('waiting for owner approval');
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

test('the end line must start a line — an echoed instruction mid-sentence is not an end', () => {
  expect(childHarnessEndState('end with one line that starts with CHILD_HARNESS_END done and a summary')).toBeNull();
  expect(childHarnessEndState('notes\n`CHILD_HARNESS_END done` PR 7')).toBe('done');
});

test('a lost session never continues as a fresh one — incomplete budget with the reason', async () => {
  let calls = 0;
  const result = await continueChildHarness({
    goal: 'no session',
    policy: POLICY,
    run: async () => { calls += 1; return { out: '중간 보고\n', exitCode: 0 }; },
  });
  expect(calls).toBe(1);
  expect(result.state).toBe('budget');
  expect(result.reason).toBe('session lost — no session id to continue');
});

test('a stop between turns ends the loop as blocked, no further turn', async () => {
  let calls = 0;
  let stopChecks = 0;
  const result = await continueChildHarness({
    goal: 'stopped cell',
    policy: POLICY,
    run: async () => { calls += 1; return { out: '{"sessionId":"s5","reply":"중간 보고"}\n', exitCode: null }; },
    // The post-turn check sees no stop; the supervisor stops before the next turn starts.
    stopped: () => ++stopChecks >= 3 ? 'cell moved' : null,
  });
  expect(calls).toBe(1);
  expect(result.state).toBe('blocked');
  expect(result.reason).toBe('stopped: cell moved');
});

test('a non-zero exit with a plain reply is not done — the same session continues', async () => {
  const exits = [1, 0];
  const result = await continueChildHarness({
    goal: 'crashy',
    policy: POLICY,
    run: async () => ({ out: '{"sessionId":"s6","reply":"wrote two files"}\n', exitCode: exits.shift() ?? 0 }),
  });
  expect(result.state).toBe('done');
  expect(result.turns).toBe(2);
});

test('cap = min(policy, budget wall / per-turn wall, budget turns - 1)', () => {
  // 출처: 내부 문서 `WORKER-UNIFY` §19-3 rule 5 — a fixture policy (4 continues · 15-minute turns), not the live YAML
  const settings = { maxContinues: 4, perTurnWallMs: 900_000 };
  expect(childHarnessContinueCap(settings, null).cap).toBe(4);
  expect(childHarnessContinueCap(settings, { wallClockMs: 1_500_000 }).cap).toBe(1);
  expect(childHarnessContinueCap(settings, { wallClockMs: 60_000 }).cap).toBe(0);
  const both = { ...settings, maxTotal: 12 };
  expect([null, { turns: 6 }, { turns: 3 }, { wallClockMs: 60_000 }].map(b => childHarnessContinueCap(both, b).most)).toEqual([12, 5, 2, 0]);
  expect(childHarnessContinueCap(settings, { wallClockMs: 36_000_000, turns: 3 }).cap).toBe(2);
  expect(parseChildHarnessBudget('{"wallClockMs":1500000,"turns":3}')).toEqual({ wallClockMs: 1500000, turns: 3 });
  expect(parseChildHarnessBudget('not json')).toBeNull();
});

test('the policy continue block is read from YAML; a missing number is an error, not a guess', () => {
  const parsed = parseChildHarnessContinueSettings({ max_continues: 3, per_turn_wall_min: 10 }); // 출처: 내부 문서 `WORKER-UNIFY` §19-3 (fixture)
  expect(parsed.settings).toEqual({ maxContinues: 3, perTurnWallMs: 600_000 }); // 출처: 내부 문서 `WORKER-UNIFY` §19-3 (10 min = 600 000 ms)
  expect(parseChildHarnessContinueSettings({ per_turn_wall_min: 10 }).settings).toBeNull();
  const live = loadChildHarnessContinueSettings(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'worker-fleet.yaml'));
  expect(Number.isInteger(live.maxContinues)).toBe(true);
  expect(Number.isFinite(live.perTurnWallMs)).toBe(true);
});

test('a result without a PR ends the work only when nothing is left to do', () => {
  expect(childResultWithoutPr('CHILD_RESULT C pr=none already true')).toBe(true);
  expect(childResultWithoutPr('도구 한도에 닿았다.\nCHILD_RESULT C pr=none already true')).toBe(true);
  expect(childResultWithoutPr('도구 한도에 닿았다.\nCHILD_RESULT C pr=none interim: still checking')).toBe(false);
  expect(childResultWithoutPr('Tool budget exhausted.\nCHILD_RESULT C pr=none needs-decompose two areas')).toBe(true);
  expect(childResultWithoutPr('CHILD_RESULT C pr=none head=abc interim: cause found, but the tool budget ran out')).toBe(false);
  expect(childResultWithoutPr('Tool budget exhausted before any change.\nCHILD_RESULT C pr=none head=abc')).toBe(false);
  expect(childResultWithoutPr('Opened a pull request')).toBe(false);
});

test('the last words of two real bodies whose tool calls ran out are not an end (fleet batches 17018 and 17050)', () => {
  const real = [
    'CHILD_RESULT FAIL-STRUCT-FF80E299E95FEDB61554-603 pr=none head=2116e88cf2 expect=unknown evidence=none interim: budget exhausted after locating the defect — watch KPI counts 0/3 passes (lease-timeout row, non-gating p2/p3) against an absolute threshold of 1 while the real canary decision is 1-of-gates/decision-based (fleet-lead.ts:147 vs fleet-canary.yaml bulk_open) — fix, scene, tests, commit and push still to do.',
    'CHILD_RESULT FAIL-STRUCT-024C589AEDDD1DF9975F-1344 pr=none head=85dfc99a254c expect=pending evidence=eln sim run ops/FAIL-STRUCT-024C589AEDDD1DF9975F-1344 --cell FAIL-STRUCT-024C589AEDDD1DF9975F-1344 interim: mechanism located by reading main (heal feed re-counts a stable net-unreachable row 265×; fence gap), but tool budget ran out before reproduction, fix, sim scene, commit and push — no code change made, nothing unverified claimed.',
  ];
  expect(real.map(childResultWithoutPr)).toEqual([false, false]);
});
