import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGoal, goalBriefText, goalInForce, type GoalInput } from './goal-brief.js';
import { liveDuty, liveGoalBrief, liveGoalPolicy, mainGoalWords } from './goal-live.js';
import { appendRow } from './live.js';

const now = new Date('2026-12-22T03:00:00Z');
const input: GoalInput = { release: '0.4.24', main: '캡슐 함대가 여러 호스트에서 착지까지 돈다', why: '여러 구독을 한 PR 에 쓰려고', quote: '완전 마무리', by: 'DIRECTOR',
  untilMs: Date.parse('2026-12-23T03:00:00Z'), doneWhen: ['스팟 VM 안에서 착지 1건'], keep: ['착지 50/h'], priorities: ['캡슐 몸 성공률'] };
const policy = liveGoalPolicy();

test('only the CEO or DIRECTOR writes the goal, and it always ends', () => {
  expect(decideGoal({ ...input, by: 'GUARDIAN' }, policy, now, 'g')).toEqual({ error: 'GUARDIAN 는 목표를 쓸 수 없다 — 쓰는 이: CEO · DIRECTOR' });
  for (const untilMs of [null, now.getTime() - 1, now.getTime() + 49 * 3_600_000]) expect(decideGoal({ ...input, untilMs }, policy, now, 'g')).toHaveProperty('error');
  expect(decideGoal({ ...input, doneWhen: [] }, policy, now, 'g')).toEqual({ error: '--done 가 하나도 없다' });
  expect(decideGoal({ ...input, keep: [] }, policy, now, 'g')).toEqual({ error: '--keep 가 하나도 없다' });
});

test('an organ reads the newest goal from the phase ledger, and «목표 모름» once it expired', () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-'));
  expect(liveGoalBrief(root, now)).toContain('목표 모름 — 목표 행이 없다');
  const old = decideGoal({ ...input, main: '옛 목표', untilMs: Date.parse('2026-12-24T00:00:00Z') }, policy, now, 'g1'); const cur = decideGoal(input, policy, now, 'g2');
  if ('error' in old || 'error' in cur) throw new Error('refused');
  appendRow(root, old.row); appendRow(root, cur.row);
  const text = liveGoalBrief(root, now);
  for (const part of ['0.4.24 · DIRECTOR', '목표: 캡슐 함대가', '왜: 여러 구독을', '- 착지 50/h', '- 캡슐 몸 성공률']) expect(text).toContain(part);
  expect(text).not.toContain('옛 목표');
  // the newer goal expired: the older row with a later end does not come back
  const later = new Date('2026-12-23T03:00:01Z');
  expect(goalInForce([old.row, cur.row], later.getTime())).toHaveProperty('unknown');
  expect(liveGoalBrief(root, later)).toContain('목표 모름 — 0.4.24 목표가 12-23 12:00 KST 에 만료됐다');
  expect(mainGoalWords(root, now.getTime())).toBe('main=0.4.24 캡슐 함대가 여러 호스트에서 착지까지 돈다');
  expect(mainGoalWords(root, later.getTime())).toBe('main=unknown');
});

test("an organ's duty is its own card's goal and primary KPI", () => {
  const duty = liveDuty('REVIEW-LOOP') ?? '';
  expect(duty.startsWith('REVIEW-LOOP 의 임무: ')).toBe(true);
  expect(duty).toMatch(/책임 숫자 \S+ [≤≥] \d/u);
  expect(liveDuty('FLEET-LEAD')).toMatch(/fleet_goals_done_per_hour ≥ \d+$/u);
  expect(liveDuty('NOBODY')).toBeNull();
  expect(goalBriefText({ unknown: 'x' })).toContain('지어내지 않고');
});
