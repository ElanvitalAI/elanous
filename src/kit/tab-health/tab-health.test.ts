// kit/tab-health — judge ⊕ ladder. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { judgeTab, judgeTabs, kpiIncidentDue, planLlm, planTabs, quotaWait, screenClass, screenResetAt, screenSignaturesFrom, sustainedUnhealthy, type ScreenSignatures, type TabEpisode, type TabPolicy, type TabRow, type TabVerdict } from './index.js';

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

// HAND-LLM-ERROR-AUTO-RESUME (대표 12-02) — screen classes ⊕ the resume ladder. Literal signatures (not the shipped pack).
describe('screen classes · resume ladder', () => {
  const SIG: ScreenSignatures = {
    tailLines: 6,
    classes: { 'credits-mode': ['Now using usage credits'], 'llm-error-stopped': ['Could not process the request'], 'stale-build': ['⟳ 재기동 필요'], 'waiting-hq': ['완료 통지 대기'], 'no-work': ['일감 0'] },
    resumeText: '이어서',
  };
  const LP: TabPolicy = { ...P, llmResumePerTick: 6, llmResumeBackoffMin: 5, llmFailWindowMin: 30, llmFailMax: 3, kpiBreachTicksIncident: 3 };
  test('screenClass: first class in order · only the tail counts · nexus restart line is not the hand', () => {
    expect(screenClass('a\n✘ Could not process the request.\n❯', SIG)).toBe('llm-error-stopped');
    expect(screenClass('✘ Could not process the request.\nNow using usage credits', SIG)).toBe('credits-mode');
    expect(screenClass('✘ Could not process the request.\n1\n2\n3\n4\n5\n6', SIG)).toBeNull();
    expect(screenClass('⟳ nexus 재기동 필요 (nexus 옛 판)', SIG)).toBeNull();
    expect(screenClass('⟳ 재기동 필요 (새 판 4c1d)', SIG)).toBe('stale-build');
    expect(screenClass(null, SIG)).toBeNull();
    expect(screenClass('일감 0', null)).toBeNull();
  });
  test('judge ⊕ class: llm-error adds the reason · credits is never sick · waiting/no-work explain backlog only · old reasons stay', () => {
    const err = row({ screen: '✘ Could not process the request.' });
    expect(judgeTab(err, P, NOW, SIG)).toEqual(['llm-error']);
    expect(judgeTabs([err], P, NOW, SIG)[0]!.cls).toBe('llm-error-stopped');
    const credits = row({ screen: 'Now using usage credits', mail: { unacked: 4, oldestAgeMin: 50 } });
    expect(judgeTab(credits, P, NOW, SIG)).toEqual([]);
    expect(judgeTabs([credits], P, NOW, SIG)[0]!.cls).toBe('credits-mode');
    const waiting = row({ screen: '완료 통지 대기', mail: { unacked: 2, oldestAgeMin: 40 } });
    expect(judgeTab(waiting, P, NOW, SIG)).toEqual([]);
    expect(judgeTabs([waiting], P, NOW, SIG)[0]!.cls).toBe('waiting-hq');
    expect(judgeTabs([row({ screen: '일감 0' })], P, NOW, SIG)[0]!.cls).toBe('no-work');
    expect(judgeTabs([row({ screen: '일감 0', seatRegistered: false })], P, NOW, SIG)[0]!.cls).toBe('unhealthy');
    expect(judgeTab(row({ screen: '⟳ 재기동 필요' }), P, NOW, SIG)).toEqual(['old-build']);
    expect(judgeTabs([row({ screen: '⟳ 재기동 필요' })], P, NOW, SIG)[0]!.cls).toBe('stale-build');
    expect(judgeTabs([row({ pane: 'WORKING' })], P, NOW, SIG)[0]!.cls).toBe('healthy');
    expect(judgeTabs([row({ hand: { state: 'idle', cell: 'C-1' } })], P, NOW, SIG)[0]!.cls).toBe('healthy');
    expect(judgeTabs([row()], P, NOW, SIG)[0]!.cls).toBe('no-work');
  });
  test('planTabs leaves llm-error and credits tabs to their own lanes (even under an escalated episode)', () => {
    expect(planTabs([v('H-1', ['llm-error', 'mail-unwatched'], { cls: 'llm-error-stopped' })], [ep('H-1')], P, NOW)).toEqual([]);
    expect(planTabs([v('H-2', [], { cls: 'credits-mode' })], [ep('H-2', { state: 'escalated', restarts: 2 })], P, NOW)).toEqual([]);
  });
  test('planLlm: first resume at once · backoff · cap 6 (fewest first) · 3 in 30 min → one proposal, no resume', () => {
    const sick = (seat: string) => v(seat, ['llm-error'], { cls: 'llm-error-stopped' });
    const eight = ['H-1', 'H-2', 'H-3', 'H-4', 'H-5', 'H-6', 'H-7', 'H-8'].map(sick);
    const out = planLlm(eight, [{ seat: 'H-1', resumes: [ago(6)], proposed: false }], LP, NOW);
    expect(out.map(s => `${s.action}:${s.seat}`)).toEqual(['resume-llm:H-2', 'resume-llm:H-3', 'resume-llm:H-4', 'resume-llm:H-5', 'resume-llm:H-6', 'resume-llm:H-7']);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(3)], proposed: false }], LP, NOW)).toEqual([]);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(25), ago(15), ago(5)], proposed: false }], LP, NOW).map(s => s.action)).toEqual(['propose-provider-switch']);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(25), ago(15), ago(5)], proposed: true }], LP, NOW)).toEqual([]);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(55), ago(45), ago(35)], proposed: true }], LP, NOW)).toEqual([]);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(45), ago(35), ago(4)], proposed: false }], LP, NOW).map(s => s.action)).toEqual([]);
    expect(planLlm([sick('H-1')], [{ seat: 'H-1', resumes: [ago(45), ago(35), ago(6)], proposed: false }], LP, NOW).map(s => s.action)).toEqual(['resume-llm']);
    expect(planLlm([v('H-9', ['llm-error'], { cls: 'credits-mode' })], [], LP, NOW)).toEqual([]);
  });
  test('kpiIncidentDue: 3 breaching ticks · unset never', () => {
    expect([1, 2, 3, 4].map(n => kpiIncidentDue(n, LP))).toEqual([false, false, true, true]);
    expect(kpiIncidentDue(9, P)).toBe(false);
  });
  test('the pack parser refuses a malformed pack', () => {
    expect(() => screenSignaturesFrom({ tail_lines: 0, resume_text: 'x', classes: {} })).toThrow('tail_lines');
    expect(() => screenSignaturesFrom({ tail_lines: 5, resume_text: 'x', classes: { 'credits-mode': ['a'] } })).toThrow('classes.llm-error-stopped');
  });
});

describe('escalated retry · exhausted llm tabs (HAND-LLM-ERROR-AUTO-RESUME)', () => {
  const RP: TabPolicy = { ...P, escalatedRetryMin: 120 };
  test('an escalated tab still sick: nothing before 120 min · one restart after · unset = never', () => {
    expect(planTabs([v('H-1', ['old-build'])], [ep('H-1', { state: 'escalated', restarts: 2, lastRestartAt: ago(119) })], RP, NOW)).toEqual([]);
    expect(planTabs([v('H-1', ['old-build'])], [ep('H-1', { state: 'escalated', restarts: 2, lastRestartAt: ago(121) })], RP, NOW).map(s => `${s.action}:${s.seat}`)).toEqual(['restart-resume:H-1']);
    expect(planTabs([v('H-1', ['old-build'])], [ep('H-1', { state: 'escalated', restarts: 2, lastRestartAt: ago(500) })], P, NOW)).toEqual([]);
  });
  test('an llm-error tab joins the restart ladder only once its resumes are exhausted', () => {
    expect(planTabs([v('H-1', ['llm-error'], { cls: 'llm-error-stopped' })], [], P, NOW)).toEqual([]);
    expect(planTabs([v('H-1', ['llm-error'], { cls: 'llm-error-stopped', llmExhausted: true })], [], P, NOW).map(s => s.action)).toEqual(['restart-resume']);
  });
});

// ACP-PARITY-RESUME-RESET — a quota-exhausted hand is resumed after its window's reset, never into the closed window.
describe('quota-exhausted · resume after the reset (ACP-PARITY-RESUME-RESET)', () => {
  const QSIG: ScreenSignatures = {
    tailLines: 6,
    classes: { 'credits-mode': ['Now using usage credits'], 'quota-exhausted': ['Rate limit exceeded or provider overloaded', 'hit your usage limit'], 'llm-error-stopped': ['Could not process the request'], 'stale-build': ['⟳ 재기동 필요'], 'waiting-hq': ['완료 통지 대기'], 'no-work': ['일감 0'] },
    resumeText: '이어서',
  };
  const QP: TabPolicy = { ...P, llmResumePerTick: 6, llmResumeBackoffMin: 5, llmFailWindowMin: 30, llmFailMax: 3, quotaResetGraceMin: 2, quotaUnknownWaitMin: 15, quotaProbeMaxMin: 360, quotaHandoffMin: 60 };
  const CARD = '✘ Could not process the request. (Rate limit exceeded or provider overloaded) · resets 2026-11-30T07:30:00.000Z\n  ↑ recall input → Enter resend · check /provider · /resume to continue\n❯ ';
  const q = (seat: string, resetAt: string | null) => v(seat, ['llm-error'], { cls: 'quota-exhausted', quotaResetAt: resetAt });

  test('the screen: quota wins over the generic llm-error · the reset instant read from the quota line · older pack without the class still parses', () => {
    expect(screenClass(CARD, QSIG)).toBe('quota-exhausted');
    expect(screenResetAt(CARD, QSIG, NOW)).toBe('2026-11-30T07:30:00.000Z');
    expect(screenResetAt("■ You've hit your usage limit. Try again in 2 hours 5 minutes.\n❯", QSIG, NOW)).toBe('2026-11-30T08:05:00.000Z');
    expect(screenResetAt('2026-11-29T01:00:00Z log line\n✘ Could not process the request. (Rate limit exceeded or provider overloaded)\n❯', QSIG, NOW)).toBeNull();
    const verdict = judgeTabs([row({ screen: CARD })], P, NOW, QSIG)[0]!;
    expect([verdict.cls, verdict.reasons, verdict.quotaResetAt]).toEqual(['quota-exhausted', ['llm-error'], '2026-11-30T07:30:00.000Z']);
    const old = screenSignaturesFrom({ tail_lines: 5, resume_text: 'x', classes: { 'credits-mode': ['CREDITS'], 'llm-error-stopped': ['Could not process'], 'stale-build': ['STALE'], 'waiting-hq': ['WAIT'], 'no-work': ['NOWORK'] } });
    expect(screenClass('Could not process. (Rate limit exceeded or provider overloaded)', old)).toBe('llm-error-stopped');
    expect(() => screenSignaturesFrom({ tail_lines: 5, resume_text: 'x', classes: { 'credits-mode': ['a'], 'quota-exhausted': [], 'llm-error-stopped': ['b'], 'stale-build': ['c'], 'waiting-hq': ['d'], 'no-work': ['e'] } })).toThrow('classes.quota-exhausted');
  });

  test('reset named and ahead → no resume until reset + grace, then one resume', () => {
    const e = { seat: 'H-1', resumes: [], proposed: false, quotaSeenAt: ago(10) };
    expect(planLlm([q('H-1', '2026-11-30T06:20:00.000Z')], [e], QP, NOW)).toEqual([]);
    expect(quotaWait(q('H-1', '2026-11-30T06:20:00.000Z'), e, QP, NOW)).toEqual({ dueAt: '2026-11-30T06:22:00.000Z', source: 'reset', resetAt: '2026-11-30T06:20:00.000Z', handoff: false });
    expect(planLlm([q('H-1', ago(1))], [e], QP, NOW)).toEqual([]);
    expect(planLlm([q('H-1', ago(3))], [e], QP, NOW).map(s => `${s.action}:${s.seat}`)).toEqual(['resume-llm:H-1']);
  });

  test('no reset named → wait 15 min after the stop · then a probe · a failed probe waits 15 more (no hammering)', () => {
    expect(planLlm([q('H-1', null)], [{ seat: 'H-1', resumes: [], proposed: false, quotaSeenAt: ago(14) }], QP, NOW)).toEqual([]);
    expect(planLlm([q('H-1', null)], [{ seat: 'H-1', resumes: [], proposed: false, quotaSeenAt: ago(15) }], QP, NOW).map(s => s.action)).toEqual(['resume-llm']);
    expect(planLlm([q('H-1', null)], [{ seat: 'H-1', resumes: [ago(10)], proposed: false, quotaSeenAt: ago(30) }], QP, NOW)).toEqual([]);
    expect(planLlm([q('H-1', null)], [{ seat: 'H-1', resumes: [ago(16)], proposed: false, quotaSeenAt: ago(31) }], QP, NOW).map(s => s.action)).toEqual(['resume-llm']);
    // a first sighting (no case memory yet) waits too
    expect(planLlm([q('H-1', null)], [], QP, NOW)).toEqual([]);
  });

  test('reset in the past but older than the last probe = stale (clock skew / old card) → the unknown wait, not a resume loop', () => {
    const e = { seat: 'H-1', resumes: [ago(4)], proposed: false, quotaSeenAt: ago(40), quotaResetAt: ago(20) };
    expect(quotaWait(q('H-1', ago(20)), e, QP, NOW)).toEqual({ dueAt: '2026-11-30T06:11:00.000Z', source: 'unknown', resetAt: null, handoff: false });
    expect(planLlm([q('H-1', ago(20))], [e], QP, NOW)).toEqual([]);
  });

  test('a far (or skewed) reset is capped at 6 h for one probe · blocked over 60 min → ONE subscription-brain handoff proposal, still no resume', () => {
    const e = { seat: 'H-1', resumes: [], proposed: false, quotaSeenAt: ago(5) };
    expect(quotaWait(q('H-1', '2026-12-03T06:00:00.000Z'), e, QP, NOW)).toEqual({ dueAt: '2026-11-30T11:55:00.000Z', source: 'reset-capped', resetAt: '2026-12-03T06:00:00.000Z', handoff: true });
    expect(planLlm([q('H-1', '2026-12-03T06:00:00.000Z')], [e], QP, NOW).map(s => `${s.action}:${s.seat}`)).toEqual(['propose-brain-handoff:H-1']);
    expect(planLlm([q('H-1', '2026-12-03T06:00:00.000Z')], [{ ...e, handoffProposed: true }], QP, NOW)).toEqual([]);
    expect(planLlm([q('H-1', '2026-12-03T06:00:00.000Z')], [{ ...e, quotaSeenAt: ago(361) }], QP, NOW).map(s => s.action)).toEqual(['resume-llm']);
  });

  test('a tab that died while waiting is the restart ladder\'s (exited wins) — the quota lane plans nothing for it', () => {
    const died = judgeTabs([row({ pane: 'EXITED', screen: CARD })], P, NOW, QSIG)[0]!;
    expect([died.reasons, died.cls]).toEqual([['exited'], 'unhealthy']);
    expect(planLlm([died], [{ seat: 'HAND-01', resumes: [], proposed: false, quotaSeenAt: ago(30) }], QP, NOW)).toEqual([]);
  });

  test('a quota tab inside its planned wait is not counted in the KPI (a decision, not a fault) · past its due it counts again', () => {
    expect(sustainedUnhealthy([q('H-1', null)], [ep('H-1', { detectedAt: ago(30) })], QP, NOW)).toBe(1);
    expect(sustainedUnhealthy([{ ...q('H-1', null), quotaWaiting: true }], [ep('H-1', { detectedAt: ago(30) })], QP, NOW)).toBe(0);
  });

  test('without the quota policies (older caller) a quota tab is resumed like any llm-error tab', () => {
    expect(planLlm([q('H-1', '2026-11-30T06:20:00.000Z')], [], { ...P, llmResumePerTick: 6 }, NOW).map(s => s.action)).toEqual(['resume-llm']);
  });
});
