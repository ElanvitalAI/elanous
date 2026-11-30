// kit/tab-health — judge ⊕ ladder. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { judgeTab, judgeTabs, planTabs, sustainedUnhealthy, type TabEpisode, type TabPolicy, type TabRow, type TabVerdict } from './index.js';

// 출처: .rules/ 규칙 11 — 시험 고정값(제품과 독립) · 출하 숫자는 graphs/triggers/hand-tab-health.yaml body.policies
const P: TabPolicy = { mailUnreadMin: 10, queueStuckMin: 5, noTurnMin: 30, sustainMin: 15, maxPerTick: 3, restartsBeforeIncident: 2, restartSettleMin: 5, bgDeferDeadlineMin: 60 };
const NOW = new Date('2026-11-30T06:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const row = (o: Partial<TabRow> = {}): TabRow => ({ seat: 'HAND-01', role: 'hand', pane: 'IDLE', since: ago(2), build: { age: 'current' }, stalled: false, queue: 0,
  lastTurn: { at: ago(2), outcome: 'did' }, mail: { unacked: 0, oldestAgeMin: null }, hand: { state: 'idle', cell: null }, session: 's1', ...o });
const ep = (seat: string, o: Partial<TabEpisode> = {}): TabEpisode => ({ seat, detectedAt: ago(1), state: 'detected', restarts: 0, lastRestartAt: null, restartOk: false, woke: false, ...o });
const v = (seat: string, reasons: TabVerdict['reasons'], o: Partial<TabVerdict> = {}): TabVerdict => ({ seat, reasons, working: false, session: 's', pane: 'IDLE', ...o });

describe('judgeTab', () => {
  test('healthy idle hand · non-hands and pane-less hands are not ours', () => {
    expect(judgeTab(row(), P, NOW)).toEqual([]);
    expect(judgeTab(row({ role: 'coordinator', pane: 'EXITED' }), P, NOW)).toEqual([]);
    expect(judgeTab(row({ pane: 'NO-PANE', build: { age: 'older' } }), P, NOW)).toEqual([]);
  });
  test('exited · stalled win over everything', () => {
    expect(judgeTab(row({ pane: 'EXITED', build: { age: 'older' } }), P, NOW)).toEqual(['exited']);
    expect(judgeTab(row({ pane: 'WORKING', stalled: true }), P, NOW)).toEqual(['stalled']);
  });
  test('a working hand is never unhealthy (old build included)', () => {
    expect(judgeTab(row({ pane: 'WORKING', build: { age: 'older' }, queue: 3 }), P, NOW)).toEqual([]);
  });
  test('old build · mail watch · stuck queue · no turn · failed turn', () => {
    expect(judgeTab(row({ build: { age: 'older' } }), P, NOW)).toEqual(['old-build']);
    expect(judgeTab(row({ mail: { unacked: 2, oldestAgeMin: 12 } }), P, NOW)).toEqual(['mail-unwatched']);
    expect(judgeTab(row({ mail: { unacked: 2, oldestAgeMin: 4 } }), P, NOW)).toEqual([]);
    expect(judgeTab(row({ queue: 1, since: ago(6) }), P, NOW)).toEqual(['queue-stuck']);
    expect(judgeTab(row({ queue: 1, since: ago(3) }), P, NOW)).toEqual([]);
    expect(judgeTab(row({ hand: { state: 'idle', cell: 'C-1' }, lastTurn: { at: ago(31), outcome: 'did' } }), P, NOW)).toEqual(['no-turn']);
    expect(judgeTab(row({ lastTurn: { at: ago(31), outcome: 'did' } }), P, NOW)).toEqual([]);
    expect(judgeTab(row({ lastTurn: { at: ago(1), outcome: 'failed' } }), P, NOW)).toEqual(['turn-failed']);
  });
});

describe('planTabs', () => {
  test('restarts capped per tick, fewest restarts first · working hands skipped', () => {
    const vs = ['H-1', 'H-2', 'H-3', 'H-4'].map(s => v(s, ['queue-stuck']));
    const eps = [ep('H-1', { restarts: 1, lastRestartAt: ago(6), restartOk: true }), ep('H-2', { restarts: 1, lastRestartAt: ago(6), restartOk: true }), ep('H-3', { restarts: 1, lastRestartAt: ago(6), restartOk: true }), ep('H-4')];
    expect(planTabs([...vs, v('H-5', ['old-build'], { working: true })], eps, P, NOW).map(s => `${s.action}:${s.seat}`)).toEqual(['restart-resume:H-4', 'restart-resume:H-1', 'restart-resume:H-2']);
  });
  test('not settled → wait · at the limit and settled → one incident · escalated → nothing', () => {
    expect(planTabs([v('H-1', ['exited'])], [ep('H-1', { restarts: 1, lastRestartAt: ago(2) })], P, NOW)).toEqual([]);
    expect(planTabs([v('H-1', ['exited'])], [ep('H-1', { restarts: 2, lastRestartAt: ago(6) })], P, NOW).map(s => s.action)).toEqual(['incident']);
    expect(planTabs([v('H-1', ['exited'])], [ep('H-1', { restarts: 2, lastRestartAt: ago(2) })], P, NOW)).toEqual([]);
    expect(planTabs([v('H-1', ['exited'])], [ep('H-1', { state: 'escalated', restarts: 2, lastRestartAt: ago(60) })], P, NOW)).toEqual([]);
  });
  test('healthy after a restart → one work-next wake, then recover · healthy without a case → nothing', () => {
    expect(planTabs([v('H-1', [])], [ep('H-1', { state: 'acting', restarts: 1, restartOk: true })], P, NOW).map(s => s.action)).toEqual(['wake-work-next']);
    expect(planTabs([v('H-1', [])], [ep('H-1', { state: 'acting', restarts: 1, restartOk: true, woke: true })], P, NOW).map(s => s.action)).toEqual(['recover']);
    expect(planTabs([v('H-1', [])], [ep('H-1')], P, NOW).map(s => s.action)).toEqual(['recover']);
    expect(planTabs([v('H-1', [])], [], P, NOW)).toEqual([]);
  });
});

  test('KPI = unhealthy tabs older than sustain_min · null rows = unknown', () => {
    const vs = [v('H-1', ['old-build']), v('H-2', ['exited']), v('H-3', [])];
    expect(sustainedUnhealthy(vs, [ep('H-1', { detectedAt: ago(16) }), ep('H-2', { detectedAt: ago(14) }), ep('H-3', { detectedAt: ago(40) })], P, NOW)).toBe(1);
    expect(sustainedUnhealthy(null, [], P, NOW)).toBeNull();
  });

  test('HAND-TAB-HEAL-STEWARD: seat-unregistered, mail-watch disconnected, bg defer & deadline HITL, post-restart unread wake', () => {
    expect(judgeTab(row({ seatStateExists: false }), P, NOW)).toEqual(['seat-unregistered']);
    expect(judgeTab(row({ seatRegistered: false, mailWatchConnected: false }), P, NOW)).toEqual(['seat-unregistered', 'mail-unwatched']);

    // Active bg within deadline: deferred (not sick, not restarted); past deadline: bgDeadlineExceeded -> HITL incident, never restart
    const bgFresh = judgeTabs([row({ seat: 'H-BG', build: { age: 'older' }, activeBgTasks: 1, bgStartedAt: ago(15) })], P, NOW);
    expect(bgFresh[0]!.reasons).toEqual([]);
    expect(bgFresh[0]!.bgDeferred).toBe(true);
    expect(planTabs(bgFresh, [], P, NOW)).toEqual([]);

    const bgLate = judgeTabs([row({ seat: 'H-BG', build: { age: 'older' }, activeBgTasks: 1, bgStartedAt: ago(65) })], P, NOW);
    expect(bgLate[0]!.reasons).toEqual(['old-build']);
    expect(bgLate[0]!.bgDeadlineExceeded).toBe(true);
    expect(planTabs(bgLate, [ep('H-BG')], P, NOW).map(s => s.action)).toEqual(['incident']);

    // After restart, registered + desired build with legacy unread mail triggers wake-work-next (not a second restart)
    const afterRestart = v('H-1', ['mail-unwatched', 'no-turn'], { unreadCount: 50, seatRegistered: true, buildAge: 'current', mailWatchConnected: true });
    expect(planTabs([afterRestart], [ep('H-1', { state: 'acting', restarts: 1, restartOk: true, lastRestartAt: ago(6) })], P, NOW).map(s => s.action)).toEqual(['wake-work-next']);
    // Readback: unread count actively dropping after wake -> wait without restarting
    const draining = v('H-1', ['mail-unwatched'], { unreadCount: 20, seatRegistered: true, buildAge: 'current', mailWatchConnected: true });
    expect(planTabs([draining], [ep('H-1', { state: 'acting', restarts: 1, restartOk: true, woke: true, unreadAtWake: 50, lastRestartAt: ago(6) })], P, NOW)).toEqual([]);
    // Working on current build after wake -> recover closes the healing case
    const workingClean = v('H-1', [], { working: true, seatRegistered: true, buildAge: 'current' });
    expect(planTabs([workingClean], [ep('H-1', { state: 'acting', restarts: 1, restartOk: true, woke: true })], P, NOW).map(s => s.action)).toEqual(['recover']);
  });
