// SEAT-QUIET scenes (SEAT-AUTOPILOT-DEFAULT-OFF · SEAT-GOAL-CONTINUE-SWITCH · SEAT-MAIL-WAKE-CROWN-COS-ONLY · 대표 12-19).
// Real modules end to end: the autopilot controller on a temp state file · the goal-continue controller · the seat-mail watcher
// with the real TUI queue and the repo's seat-quiet.yaml. Fakes only at the boundary (the ledger read · the turn opener · the clock).
// Each scene names the RED it would show if the repair were switched off.
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutopilot } from '../session-autopilot/autopilot.js';
import { createGoalContinue } from '../tui/input/goal-continue.js';
import type { StartTurnIfIdleOptions, StartTurnIfIdleResult } from '../tui/input/internal-turn.js';
import { createNextTuiQueue } from '../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../tui/seat-mail-arrival.js';
import type { SeatMailMessage } from '../tui/seat-message-receipts.js';
import { stripQueueModelContext } from '../chat/interjection.js';
import { humanLastContent } from '../session/human-envelope.js';
import { createSeatQuietMail, loadSeatQuietPolicy, mailWakesSeat, parseSeatQuietPolicy, seatGoalContinueEnabled, seatMailWakeMode } from './seat-quiet-policy.js';

const root = mkdtempSync(join(tmpdir(), 'seat-quiet-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let file = '';
let n = 0;
beforeEach(() => { const dir = join(root, `u${++n}`); mkdirSync(join(dir, '.autopilot'), { recursive: true }); file = join(dir, '.autopilot', 'state.json'); });
const T0 = Date.parse('2026-12-19T00:00:00.000Z');
/** The repo policy as written (no ledger overlay in a scene). */
const policy = loadSeatQuietPolicy({ overlay: (d) => d });

// ── ① SEAT-AUTOPILOT-DEFAULT-OFF ─────────────────────────────────────────────────────────────────────────────────────────
const pilotOf = () => createAutopilot({ file, now: () => T0, coordinator: true, log: () => {}, raiseDecision: () => 'D', postProgress: () => {} });

test('① boot → coordinator autopilot OFF (persisted); a stored boot-default ON goes OFF; an explicit /autopilot on survives the reboot', () => {
  const fresh = pilotOf(); fresh.refresh();
  expect([fresh.state().on, fresh.state().by]).toEqual([false, 'default-off']); // RED without the repair: on=true by 'default'
  expect(fresh.isActive()).toBe(false);

  writeFileSync(file, JSON.stringify({ v: 1, on: true, by: 'default', since: T0 - 1000 }));
  const legacy = pilotOf(); legacy.refresh();
  expect(legacy.state().on).toBe(false);

  writeFileSync(file, JSON.stringify({ v: 1, on: true, by: 'slash', since: T0 - 1000 }));
  const explicit = pilotOf(); explicit.refresh();
  expect([explicit.state().on, explicit.state().by]).toEqual([true, 'slash']);

  const again = pilotOf(); again.refresh(); again.set({ on: false }, 'slash'); again.set({ on: true }, 'slash');
  const reboot = pilotOf(); reboot.refresh();
  expect(reboot.state().on).toBe(true);
});

test('① a default-off seat is switched on by a crown goal mail only — a setter goal mail is recorded, the switch stays off', () => {
  const pilot = pilotOf(); pilot.refresh();
  pilot.observeMail([{ msgId: 10, sender: 'OP', goal: '착지 50/h', body: 'x', text: 'msg:10' }]);
  expect(pilot.state().on).toBe(false);
  pilot.observeMail([{ msgId: 11, sender: 'OP', crownDirective: '9001', goal: '발행 먼저', body: 'x', text: 'msg:11' }]);
  expect(pilot.state().on).toBe(true);
});

// ── ② SEAT-GOAL-CONTINUE-SWITCH ──────────────────────────────────────────────────────────────────────────────────────────
const continueScene = (enabled: () => boolean) => {
  const opened: string[] = [];
  const gc = createGoalContinue({
    startTurnIfIdle: (text: string, opts: StartTurnIfIdleOptions): StartTurnIfIdleResult => { opened.push(`${opts.origin}:${text.slice(0, 12)}`); return { opened: true, turnId: `t${opened.length}` } as StartTurnIfIdleResult; },
    isEnabled: enabled, notify: () => {}, log: () => {}, defer: () => {}, seat: 'OP',
  });
  return { gc, opened };
};
const promiseOnly = { lines: ['이제 남은 PR 세 건을 착지시키겠습니다.'] } as const;
const capped = { lines: ['  진행: 3단계까지 끝냈습니다 · 남은 것: 4~5단계'], stopReason: 'max_turns' } as const;

test('② an OP seat with an open goal opens 0 self turns (goal-continue off by seat policy) — the same ends open turns when switched on', () => {
  expect(seatGoalContinueEnabled(policy, 'OP')).toBe(false);
  const off = continueScene(() => seatGoalContinueEnabled(policy, 'OP'));
  for (let i = 0; i < 5; i += 1) { off.gc.noteTurnEnded(i % 2 ? capped : promiseOnly); off.gc.check(); }
  expect(off.opened).toEqual([]); // RED without the switch: 5 self turns
  // Control: the same turn ends on a seat whose policy is on (or a non-seat TUI) do open turns — the scene is not vacuous.
  const on = continueScene(() => seatGoalContinueEnabled(parseSeatQuietPolicy({ goal_continue: { default: true } }), 'OP'));
  on.gc.noteTurnEnded(capped);
  expect(on.gc.check().opened).toBe(true);
  expect(seatGoalContinueEnabled(policy, null)).toBe(true);
});

// ── ③ SEAT-MAIL-WAKE-CROWN-COS-ONLY ──────────────────────────────────────────────────────────────────────────────────────
const mailScene = (withFilter: boolean) => {
  const queue = createNextTuiQueue({ log: () => {} });
  // THE entry wiring object (entry.ts builds exactly this and hands `wakeFilter` to both mail readers, `carry` to every turn).
  const quiet = createSeatQuietMail({ policy: () => policy });
  let inbox: SeatMailMessage[] = [];
  let turns = 0;
  const watcher = createSeatMailArrivalWatcher('/h', queue, {
    messages: { read: () => ({ seat: 'OP', messages: inbox }) },
    // The idle door: every knock with a queued mail is one turn.
    onArrived: (arrivals) => { if ((arrivals ?? []).some((a) => a.passive !== true)) turns += 1; },
    log: () => {}, turnLifeLog: () => {},
    ...(withFilter ? { wakeFilter: quiet.wakeFilter } : {}),
  });
  watcher.poll(); // baseline
  const deliver = (ms: SeatMailMessage[]) => { inbox = [...inbox, ...ms]; watcher.poll(); };
  const held = { size: () => quiet.held(), prepare: (text: string) => quiet.carry(text) };
  return { queue, held, deliver, turns: () => turns, seatMail: () => (queue.logicalItems ?? queue.items).filter((i) => i.source === 'seat-mail').length };
};
const cosCard = (id: number, priority = 0): SeatMailMessage => ({ id, from: 'COS', body: `결정 카드 ${id}: PR #${id} 처리`, kind: 'card', intent: 'decision', priority, needsAck: true, origin: { kind: 'agent', seat: 'COS' } });
const ordinary = (id: number): SeatMailMessage => ({ id, from: 'TC', body: `칸 ${id} 진행 보고`, intent: 'request', needsAck: true, origin: { kind: 'agent', seat: 'TC' } });

test('③ 10 ordinary COS cards ⊕ 10 seat mails → 0 turns · 0 queue rows · the next turn input carries «결정 필요 20 · 목록»', () => {
  const s = mailScene(true);
  s.deliver([...Array.from({ length: 10 }, (_, i) => cosCard(100 + i)), ...Array.from({ length: 10 }, (_, i) => ordinary(200 + i))]);
  expect([s.turns(), s.seatMail(), s.held.size()]).toEqual([0, 0, 20]);
  const carry = s.held.prepare('다음 회의 턴');
  expect(carry.count).toBe(20);
  expect(carry.text).toContain('[보류 우편 · 결정 필요 20]');
  expect(stripQueueModelContext(carry.text)).toBe('다음 회의 턴'); // harness context, never the person's words
  expect(carry.text).toContain('- #100 COS·card·decision — 결정 카드 100: PR #100 처리');
  expect(carry.text.endsWith('다음 회의 턴')).toBe(true);
  carry.commit();
  expect(s.held.size()).toBe(0);
  // RED without the repair: every one of them is a queue row and the door is knocked.
  const red = mailScene(false);
  red.deliver(Array.from({ length: 10 }, (_, i) => cosCard(100 + i)));
  expect(red.seatMail()).toBe(10);
  expect(red.turns()).toBeGreaterThan(0);
});

test('③ an urgent COS card (structured priority) → 1 turn at once · a crown mail → 1 turn at once · body keywords never wake', () => {
  const s = mailScene(true);
  s.deliver([{ ...cosCard(300), body: '🚨 긴급 발행 hard-stop 보안 예산 초과' }]); // keyword-only «urgent» stays held
  expect([s.turns(), s.held.size()]).toEqual([0, 1]);
  // Same priority, not a card (COS info/request mail) → held · the card → wakes at once (both through the real arrival path).
  s.deliver([{ id: 299, from: 'COS', body: 'COS 상황 공유', kind: 'info', intent: 'info', priority: 1, origin: { kind: 'agent', seat: 'COS' } }]);
  s.deliver([{ id: 298, from: 'COS', body: 'COS 요청', kind: 'request', intent: 'request', priority: 2, needsAck: true, origin: { kind: 'agent', seat: 'COS' } }]);
  // COS-CARD-WAKE-POLICY — a decision intent on an info-kind mail is not a card: held even at p1.
  s.deliver([{ id: 297, from: 'COS', body: 'COS 결정 의도 정보', kind: 'info', intent: 'decision', priority: 1, origin: { kind: 'agent', seat: 'COS' } }]);
  expect([s.turns(), s.seatMail(), s.held.size()]).toEqual([0, 0, 4]);
  s.deliver([cosCard(301, 1)]);
  expect([s.turns(), s.seatMail()]).toEqual([1, 1]);
  s.deliver([{ id: 302, from: 'TC', body: 'CROWN-BODY 원문: 발행 먼저', crownDirective: 'crown-1219-0800', origin: { kind: 'agent', seat: 'TC' } }]);
  expect([s.turns(), s.seatMail()]).toEqual([2, 2]);
  s.deliver([{ id: 303, from: 'KING', body: '대표 요청', origin: { kind: 'human' } }]);
  expect(s.turns()).toBe(3);
});

test('③ a person\'s input is never filtered: its turn opens at once and carries the held list as harness context, committed once', () => {
  const s = mailScene(true);
  s.deliver([cosCard(400), ordinary(401)]);
  expect(s.turns()).toBe(0);
  // The person's line is not seat mail — the wake rule never sees it. The TUI's turn input passes carry(); the session
  // builds the wire with humanLastContent — the list is a tagged harness block, the <human> part is the person's words only.
  const turn = s.held.prepare('대표: 지금 착지 몇 건?');
  expect(turn.count).toBe(2);
  const wire = humanLastContent(turn.text).map((b) => (b.type === 'text' ? b.text : ''));
  expect(wire.at(-1)).toBe('<human from="CEO">\n대표: 지금 착지 몇 건?\n</human>');
  expect(wire.slice(0, -1).join('\n')).toContain('[보류 우편 · 결정 필요 2]');
  expect(wire.slice(0, -1).join('\n')).toContain('#400 COS');
  // Before the child took the prompt nothing is dropped (a failed start re-carries it); after commit the next turn is clean.
  expect(s.held.prepare('x').count).toBe(2);
  turn.commit();
  expect(s.held.prepare('다음 턴').text).toBe('다음 턴');
});

test('policy: other seats keep the old rule · unknown values fall back · the ledger overlay can switch a seat', () => {
  expect(seatMailWakeMode(policy, 'OP')).toBe('crown-urgent-cos');
  expect(seatMailWakeMode(policy, 'TC')).toBe('all');
  expect(mailWakesSeat('all', { from: 'TC' }).wake).toBe(true);
  const bad = parseSeatQuietPolicy({ mail_wake: { default: 'loud', seats: { OP: 'nope' } }, goal_continue: { default: 'yes' } });
  expect([seatMailWakeMode(bad, 'OP'), seatMailWakeMode(bad, 'UX'), seatGoalContinueEnabled(bad, 'UX')]).toEqual(['crown-urgent-cos', 'all', false]);
  const overlaid = loadSeatQuietPolicy({ overlay: (d) => ({ ...(d as object), mail_wake: { ...((d as { mail_wake: object }).mail_wake), seats: { OP: 'all' } } }) });
  expect(seatMailWakeMode(overlaid, 'OP')).toBe('all');
});
