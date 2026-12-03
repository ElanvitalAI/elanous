/**
 * CAPSULE-DONE-WAKES-HAND guard — a seat parked on a capsule whose host child died is seen by run-doctor's stall ladder.
 * Literals only (rule 11): the marker text and minutes come from the policy file as read, compared to written values.
 */
import { describe, expect, test } from 'bun:test';

import { classifyHand, readHandStallPolicy, stallStep } from '../kit/hand-stall/index.js';
import { decideSelfRestart } from '../pty-shell/tui-run-state.js';
import { backgroundPending, setBackgroundPendingProbe } from '../turn-capsule/background-pending.js';
import { createChildCapsuleLedger } from '../tui-client/local-chat-turn.js';
import { readFileSync } from 'node:fs';
import { fitLogLine, NEXT_TUI_TITLE } from './core/render.js';
import { createDeadWaitTracker, nextTuiHeaderRows, seatHeadlineWithDeadWait } from './dead-wait.js';
import { readCapsuleWakePolicy } from './orphan-completion-watch.js';

describe('dead-wait tracker', () => {
  const policy = { deadWaitMs: 180_000, deadWaitMarker: '⌛ waiting · no wake source' };

  test('child exits with a running capsule → marker after 3 min idle; a turn or the completion clears it', () => {
    let now = 1_000_000;
    const t = createDeadWaitTracker(policy, () => now);
    t.progress('shell-a-1');
    expect(t.running()).toBe(1);
    expect(t.childExited(['shell-a-1'])).toBe(1);
    expect(t.running()).toBe(0);
    now += 179_000;
    expect(t.marker({ seat: true, busy: false })).toBeNull();
    now += 1_000;
    expect(t.marker({ seat: true, busy: false })).toBe('⌛ waiting · no wake source');
    expect(t.marker({ seat: false, busy: false })).toBeNull();
    expect(t.marker({ seat: true, busy: true })).toBeNull();
    t.turnStarted();
    expect(t.marker({ seat: true, busy: false })).toBeNull();
    t.progress('agent-2');
    t.childExited(['agent-2']);
    t.done('agent-2');
    now += 600_000;
    expect(t.marker({ seat: true, busy: false })).toBeNull();
  });

  test('a capsule that finished before the child exited is no wake source to lose', () => {
    const t = createDeadWaitTracker(policy, () => 0);
    t.progress('shell-b-1');
    t.done('shell-b-1');
    expect(t.childExited(['shell-b-1'])).toBe(0);
  });

  test('JUD #42260 ② race: a new child starts a capsule during the old child\'s stderr drain — only the old one is orphaned', () => {
    let now = 0;
    const t = createDeadWaitTracker(policy, () => now);
    const oldChild = createChildCapsuleLedger();
    const newChild = createChildCapsuleLedger();
    const frame = (ledger: typeof oldChild, type: 'capsule-progress' | 'capsule-done', capsuleId: string) => {
      const event = type === 'capsule-progress'
        ? { type, capsuleId, kind: 'shell' as const, sessionId: 's', at: now, line: 'x' }
        : { type, capsuleId, kind: 'shell' as const, sessionId: 's', startedAt: 0, endedAt: now, status: 'ok' as const, summary: 'x' };
      ledger.accept(event);
      if (type === 'capsule-progress') t.progress(capsuleId); else t.done(capsuleId);
    };
    frame(oldChild, 'capsule-progress', 'shell-old-1');
    frame(oldChild, 'capsule-progress', 'shell-old-2');
    frame(oldChild, 'capsule-done', 'shell-old-2');
    // the session's next child is already up and started its own capsule before the old child's exit notice lands
    frame(newChild, 'capsule-progress', 'shell-new-1');
    const exit = oldChild.exit();
    expect(exit).toEqual({ capsuleIds: ['shell-old-1'] });
    expect(t.childExited(exit.capsuleIds)).toBe(1);
    expect(t.running()).toBe(1); // the new child's capsule still holds the H9 / migrate gate
    now = 180_000;
    expect(t.marker({ seat: true, busy: false })).toBe('⌛ waiting · no wake source');
    expect(oldChild.exit()).toEqual({ capsuleIds: [] });
  });
});

describe('JUD #42260 ① the marker renders without a seat mail header', () => {
  test('header line = marker alone · marker first · no marker = base as is', () => {
    expect(seatHeadlineWithDeadWait(null, '⌛ waiting · no wake source')).toBe('⌛ waiting · no wake source');
    expect(seatHeadlineWithDeadWait('HAND-24 · mail 0', '⌛ waiting · no wake source')).toBe('⌛ waiting · no wake source · HAND-24 · mail 0');
    expect(seatHeadlineWithDeadWait('HAND-24 · mail 0', null)).toBe('HAND-24 · mail 0');
    expect(seatHeadlineWithDeadWait(null, null)).toBeNull();
  });
});

describe('policy in step: capsule-wake.yaml marker ↔ hand-stall.yaml screen hint → run-doctor ladder', () => {
  test('the real policy files: 3 min · literal marker · dependency on DSP · retarget after 10 min', () => {
    const wake = readCapsuleWakePolicy();
    expect([wake.deadWaitMs, wake.deadWaitMarker]).toEqual([180_000, '⌛ waiting · no wake source']);
    const stall = readHandStallPolicy();
    const now = Date.parse('2026-12-03T09:00:00Z');
    const since = Date.parse('2026-12-03T08:48:00Z');
    const hand = classifyHand({
      seat: 'HAND-24', address: 'gcp3:w/t/p', host: 'gcp3', activity: 'idle', status: { state: 'IDLE', since },
      screen: `⌛ waiting · no wake source · HAND-24 · mail 0 · health pending · no wake scheduled · 계획 0/0\n결론: 대기 중입니다.`,
    }, now, stall);
    expect([hand?.kind, hand?.owner, hand?.source, hand?.minutes]).toEqual(['dependency', 'DSP', 'screen', 12]);
    expect(stallStep(hand!, now, stall, {})?.action).toBe('retarget-hand');
  });
});

describe('H9 self-restart waits for a running capsule', () => {
  test('stale ∧ idle ∧ no person, but a capsule runs → no restart (background-pending)', () => {
    const base = { stale: true, turn: 'idle' as const, idleMs: 91_000, humanInputPending: false };
    expect(decideSelfRestart({ ...base, backgroundPending: true })).toEqual({ restart: false, reason: 'background-pending' });
    expect(decideSelfRestart({ ...base, backgroundPending: false })).toEqual({ restart: true, reason: 'stale-idle-no-input' });
  });

  test('the probe slot: none = false · a throwing probe = false · unregister clears only its own', () => {
    expect(backgroundPending()).toBe(false);
    const off = setBackgroundPendingProbe(() => true);
    expect(backgroundPending()).toBe(true);
    const offBad = setBackgroundPendingProbe(() => { throw new Error('x'); });
    expect(backgroundPending()).toBe(false);
    off();
    expect(backgroundPending()).toBe(false);
    offBad();
  });
});

describe('JUD #42260 ① re-review — the entry header rows with an EMPTY seat line still carry the marker', () => {
  const entry = readFileSync(new URL('./entry.ts', import.meta.url), 'utf8');

  test('entry.ts builds its header only through nextTuiHeaderRows, fed by the dead-wait state', () => {
    expect(entry.includes('const header = nextTuiHeaderRows({ title: NEXT_TUI_TITLE, seatHeadline: seatMailHeader(healthSnapshot, wakeup),')).toBe(true);
    expect(entry.includes('deadWaitMarker: deadWaitShown, columns: chatColumns, fit: fitLogLine });')).toBe(true);
    // no other render path reads the seat line or gates the header on it
    expect(entry.split('seatMailHeader(healthSnapshot, wakeup)').length - 1).toBe(1);
    expect(entry.includes('seatHeadlineBase')).toBe(false);
  });

  test('the real render helpers: empty seat line + marker → row 2 is the marker; no marker → the rule row', () => {
    const rows = nextTuiHeaderRows({ title: NEXT_TUI_TITLE, seatHeadline: null, deadWaitMarker: '⌛ waiting · no wake source', columns: 80, fit: fitLogLine });
    expect(rows.length).toBe(2);
    expect(rows[1]!.includes('⌛ waiting · no wake source')).toBe(true);
    const blank = nextTuiHeaderRows({ title: NEXT_TUI_TITLE, seatHeadline: '', deadWaitMarker: null, columns: 12, fit: fitLogLine });
    expect(blank[1]).toBe('────────────');
    const both = nextTuiHeaderRows({ title: NEXT_TUI_TITLE, seatHeadline: 'HAND-24 · mail 0', deadWaitMarker: '⌛ waiting · no wake source', columns: 80, fit: fitLogLine });
    expect(both[1]!.includes('⌛ waiting · no wake source · HAND-24 · mail 0')).toBe(true);
  });
});
