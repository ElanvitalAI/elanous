// SIM — HAND-STUCK (대표 11-30 17:4x «온통 손이 들려 있다 · 왜 eln OP 가 스스로 못 푸나 · 구조적인 문제를 고민하고 개선하라»).
// Three scenes from the 17:38 board, seeds 5, two engines each: A = the pure rule (decisionSweep · supplySignal ·
// detectWaitingOnMissing) · B = the live door into a real msg ledger (sweepStandingDecisions · boardTick with a ledger-backed
// supply event · syncWaitingCases with the case ledger). Expectations are literals (rule 11), never recomputed with the product.
//   ① «만료된 결정 → 철회 · 막던 손 재개» — an OP decision with no expiry, 80 h old, cited by HAND-29 · HAND-18 blocks.
//   ② «쉬는 손 6 · 준비 칸 0 → BRD 공급 사건 1».
//   ③ «루프 상대 대기 → 주인으로 재라우팅» — HAND-* waits on DSP (dsp · voice folded) · BRD waits on CLAUDE-OP (coach).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendOnce } from '../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../msg/msg-store.js';
import { postExpiry } from '../../msg/directive-expiry.js';
import { boardTick, type BoardDeps } from '../../steward/board/tick.js';
import type { BoardCellIn, HandIn } from '../../steward/board/model.js';
import { detectWaitingOnMissing, readWaitingPolicy, syncWaitingCases, voiceTally, type PartyState } from '../../fed-state/waiting-missing.js';
import { citedIds, decisionSweep, decisionTtlMs, readHandStuckPolicy, supplySignal, type DecisionRow, type HandBlockIn } from './index.js';
import { sweepStandingDecisions } from './live.js';

const SEEDS = [1, 7, 42, 1127, 2026];
function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const shuffle = <T>(r: () => number, xs: readonly T[]): T[] => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };

const POLICY = readHandStuckPolicy();
const NOW = Date.parse('2026-11-30T08:38:00.000Z'); // 17:38 KST
const iso = (hAgo: number): string => new Date(NOW - hAgo * 3_600_000).toISOString();
const isDecider = (seat: string): boolean => ['OP', 'BRD', 'TC', 'JUD'].includes(seat.toUpperCase());

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const store = (): MsgStore => new MsgStore(join(tmp('hand-stuck-'), 'messages.db'));
const back = (s: MsgStore, id: number, created: string, expires: string | null): void => { s.db.query('UPDATE msg_messages SET created_at = ?, expires_at = ? WHERE id = ?').run(created, expires, id); };

describe('policy — graphs/policies/hand-stuck.yaml', () => {
  test('the numbers the rule reads', () => {
    // 출처: #40999 graphs/policies/hand-stuck.yaml (decision · supply)
    expect(POLICY.decision).toEqual({ decisionWaitMin: 30, ttlH: 24, maxH: 72, lookbackH: 96, reviewHandsMin: 3, deciderDepthMax: 2, sender: 'ORCHESTRATOR' });
    expect(POLICY.supply).toEqual({ reasons: ['OWNER_UNKNOWN', 'NO_WORK', 'DEPENDENCY_WAIT'], margin: 0, space: 'board' });
  });
  test('msg post stamps a decision mail 24 h ahead; flags still win', () => {
    const now = new Date('2026-11-30T08:00:00.000Z');
    expect(decisionTtlMs()).toBe(86_400_000);
    const dayAfter = '2026-12-01T08:00:00.000Z'; const twoHoursOn = '2026-11-30T10:00:00.000Z';
    expect(postExpiry({ kind: 'decision', now, decisionTtlMs: decisionTtlMs() })).toEqual({ expiresAt: dayAfter, rule: 'decision' });
    expect(postExpiry({ kind: 'decision', now, decisionTtlMs: decisionTtlMs(), expires: '2h' })).toEqual({ expiresAt: twoHoursOn, rule: 'flag' });
    expect(postExpiry({ kind: 'decision', now })).toEqual({ rule: 'kind-unlisted' });
  });
  test('citation tokens: #id · msg:id · decision:id — not a word, not a PR-less number', () => {
    expect(citedIds('OP 결정 #13904 (미래판 WIP 금지) · msg:13990 · decision:14001')).toEqual([13904, 13990, 14001]);
    expect(citedIds('work next 금지 13904')).toEqual([]);
  });
});

describe('① 만료된 결정 → 철회 · 막던 손 재개', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const r = rng(seed);
      const rows: DecisionRow[] = shuffle(r, [
        { id: 13904, sender: 'OP', recipient: 'HAND-29', kind: 'decision', createdAt: iso(80), expiresAt: null, body: '0.4.1 명시 배정 전 미래판 WIP 금지 · JUD 우선 · work next 금지' },
        { id: 13990, sender: 'OP', recipient: 'HAND-07', kind: 'decision', createdAt: iso(2), expiresAt: iso(-22), body: 'P0 TUI 먼저' },
        { id: 14001, sender: 'HAND-05', recipient: 'HAND-06', kind: 'decision', createdAt: iso(90), expiresAt: null, body: '손이 낸 결정' },
      ]);
      const hands: HandBlockIn[] = shuffle(r, [
        { seat: 'HAND-29', state: 'BLOCKED', reason: 'HUMAN_DECISION', detail: 'OP #13904 미래판 WIP 금지' },
        { seat: 'HAND-18', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: 'work next 금지 (#13904)' },
        { seat: 'HAND-07', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: 'msg:13990' },
        { seat: 'HAND-08', state: 'IDLE', blockTexts: ['decision:13990 대기'] },
        { seat: 'HAND-09', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: '#13990' },
        { seat: 'HAND-11', state: 'WORKING', detail: '#13904' },
      ]);
      const s = decisionSweep(rows, hands, NOW, POLICY, isDecider);
      expect(s.expired.map((e) => [e.row.id, [...e.notify].sort()])).toEqual([[13904, ['HAND-18', 'HAND-29']]]);
      expect(s.blocking.map((b) => [b.row.id, b.hands])).toEqual([[13990, ['HAND-07', 'HAND-08', 'HAND-09']]]);
      expect(s.review.map((b) => b.row.id)).toEqual([13990]);
      expect(s.line).toBe('결정이 막는 손 3 — #13990 OP 3 (HAND-07 HAND-08 HAND-09)');
    });
    test(`seed ${seed} — B ledger`, () => {
      const r = rng(seed);
      const st = store();
      try {
        // A live ledger's ids are six digits; a citation token needs two or more (citedIds), so start past 100.
        for (let i = 0; i < 120; i++) st.append({ from: 'TC', to: 'HAND-90', kind: 'info', body: `filler ${i}` });
        const old = st.append({ from: 'OP', to: 'HAND-29', kind: 'decision', body: '0.4.1 명시 배정 전 미래판 WIP 금지 · JUD 우선 · work next 금지' });
        back(st, old.id, iso(80), null);
        const live = st.append({ from: 'OP', to: 'HAND-07', kind: 'decision', body: 'P0 TUI 먼저' });
        back(st, live.id, iso(2), iso(-22));
        const noise = st.append({ from: 'OP', to: 'HAND-18', kind: 'info', body: '참고' });
        back(st, noise.id, iso(100), null);
        const hands: HandBlockIn[] = shuffle(r, [
          { seat: 'HAND-29', state: 'BLOCKED', reason: 'HUMAN_DECISION', detail: `OP #${old.id} 미래판 WIP 금지` },
          { seat: 'HAND-18', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: `work next 금지 #${old.id} · 참고 #${noise.id}` },
          { seat: 'HAND-07', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: `msg:${live.id}` },
          { seat: 'HAND-09', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: `#${live.id}` },
          { seat: 'HAND-10', state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: `#${live.id}` },
        ]);
        const opts = { nowMs: NOW, policy: POLICY, live: true, isDecider };
        const first = sweepStandingDecisions(st, hands, opts);
        expect([...first.expired].sort()).toEqual([`#${old.id}→HAND-18`, `#${old.id}→HAND-29`]);
        expect(first.review).toEqual([`#${live.id}`]);
        // The blocked hands get the withdrawal through their seat mail (the door that wakes and resumes them).
        for (const seat of ['HAND-29', 'HAND-18']) {
          const mail = st.list(seat, 0, 50).filter((m) => m.from === 'ORCHESTRATOR');
          expect(mail.length).toBe(1);
          expect(mail[0]!.body.startsWith(`[결정 만료 · #${old.id}] OP 결정(`)).toBe(true);
          expect(mail[0]!.body.includes('지금 재개한다(eln work next)')).toBe(true);
        }
        // The lapsed decision is closed in the ledger: no unread read serves it again.
        expect(st.list('HAND-29', 0, 50).some((m) => m.id === old.id)).toBe(false);
        // Machine mail to OP rides OP's 30-min digest (SIGNAL-DIET · msg_op_digest_pending) — never a separate turn.
        const opMail = (): Array<{ body: string }> => st.db.query("SELECT body FROM msg_op_digest_pending WHERE recipient = 'OP' ORDER BY id").all() as Array<{ body: string }>;
        const op = opMail();
        expect(op.filter((m) => m.body.startsWith(`[결정 재검토 · #${live.id}] OP 결정(`)).length).toBe(1);
        expect(op.filter((m) => m.body === `[결정이 막는 손] 결정이 막는 손 3 — #${live.id} OP 3 (HAND-07 HAND-09 HAND-10)`).length).toBe(1);
        // Idempotent: a second tick in the same hour writes nothing.
        const second = sweepStandingDecisions(st, hands, opts);
        expect(second.expired).toEqual([]);
        expect(second.review).toEqual([]);
        expect(opMail().length).toBe(2);
      } finally { st.close(); }
    });
  }
});

// ② — the 17:38 board: 0.4.1 green 157 (merge/sign waits) · yellow writer-held · six hands with nothing to pull.
function boardWorld(seed: number): { cells: BoardCellIn[]; hands: HandIn[] } {
  const r = rng(seed);
  const cells: BoardCellIn[] = [];
  for (let i = 0; i < 157; i++) cells.push({ id: `D${i}`, title: `done ${i}`, status: 'green', updatedAt: iso(3) });
  for (let i = 0; i < 4; i++) cells.push({ id: `W${i}`, title: `umbrella ${i}`, status: 'yellow', owner: `HAND-${40 + i}`, updatedAt: iso(1) });
  const six: HandIn[] = [
    { seat: 'HAND-29', space: 'HND', idle: false, state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', detail: 'OP #13904' },
    { seat: 'HAND-18', space: 'HND', idle: false, state: 'BLOCKED', reason: 'DEPENDENCY_WAIT' },
    { seat: 'HAND-21', space: 'HND', idle: false, state: 'BLOCKED', reason: 'OWNER_UNKNOWN' },
    { seat: 'HAND-22', space: 'HND', idle: false, state: 'BLOCKED', reason: 'NO_WORK' },
    { seat: 'HAND-23', space: 'HND', idle: true, state: 'IDLE' },
    { seat: 'HAND-24', space: 'HND', idle: true, state: 'IDLE' },
  ];
  // The umbrella writers are blocked too, but they hold a cell — not starved.
  const writers: HandIn[] = [0, 1, 2, 3].map((i) => ({ seat: `HAND-${40 + i}`, space: 'HND', idle: false, state: 'BLOCKED', reason: 'DEPENDENCY_WAIT' }));
  return { cells: shuffle(r, cells), hands: shuffle(r, [...six, ...writers]) };
}

function boardDeps(w: { cells: BoardCellIn[]; hands: HandIn[] }, dir: string, at: number, sink: (key: string, to: string, line: string) => void): BoardDeps {
  return {
    dir, live: true, now: () => new Date(at), version: () => '0.4.1', nextVersion: () => '0.4.2', phase: () => 'build', cells: () => w.cells, hands: () => w.hands,
    scopeOf: () => 'HND', isCoordinator: (s) => isDecider(s), waitingOn: () => null, readOrder: () => ({ order: [] }), writeOrder: () => {},
    publishedAt: () => null, resetPhase: () => {}, returnCell: () => false, owner: () => 'OP', card: () => {}, cardCap: () => 3,
    stuckPolicy: () => POLICY, supplyTo: (space) => (space === 'board' ? 'BRD' : null), supplyEvent: sink,
  };
}

describe('② 쉬는 손 6 · 준비 칸 0 → BRD 공급 사건 1', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const w = boardWorld(seed);
      const s = supplySignal(w.hands.map((h) => ({ ...h, holds: h.seat.startsWith('HAND-4') ? 1 : 0 })), 0, POLICY);
      expect(s.idle).toBe(2);
      expect(s.blocked).toEqual({ DEPENDENCY_WAIT: 2, OWNER_UNKNOWN: 1, NO_WORK: 1 });
      expect(s.starved).toBe(6);
      expect(s.fire).toBe(true);
      expect(s.reasonsLine).toBe('손 막힘 사유: DEPENDENCY_WAIT 6 · NO_WORK 1 · OWNER_UNKNOWN 1');
      expect(supplySignal(w.hands.map((h) => ({ ...h, holds: h.seat.startsWith('HAND-4') ? 1 : 0 })), 6, POLICY).fire).toBe(false);
    });
    test(`seed ${seed} — B board tick ⊕ ledger`, () => {
      const w = boardWorld(seed);
      const st = store();
      try {
        const sink = (key: string, to: string, line: string): void => { appendOnce(st, key, () => ({ from: 'ORCHESTRATOR', to, body: line, kind: 'request', intent: 'decision', refs: [key] })); };
        const dir = tmp('board-supply-');
        const t1 = boardTick(boardDeps(w, dir, NOW, sink));
        const t2 = boardTick(boardDeps(w, dir, NOW + 10 * 60_000, sink));
        expect(t1.supply?.event?.to).toBe('BRD');
        expect(t1.supply?.event?.key).toBe('board-supply:0.4.1:2026-11-30T08');
        expect(t2.supply?.event?.key).toBe('board-supply:0.4.1:2026-11-30T08');
        expect(t1.digest.endsWith(' · starved 6/ready 0! · 손 막힘 사유: DEPENDENCY_WAIT 6 · NO_WORK 1 · OWNER_UNKNOWN 1')).toBe(true);
        const brd = st.list('BRD', 0, 50);
        expect(brd.length).toBe(1);
        expect(brd[0]!.body).toBe('[공급 사건 · 0.4.1] 일 없는 손 6 (쉬는 손 2 · 공급 막힘 DEPENDENCY_WAIT 2 · NO_WORK 1 · OWNER_UNKNOWN 1) > 준비 칸 0'
          + ' — 우산 칸을 쪼개 준비 칸을 만들거나 다음 판(0.4.2) 칸을 앞당긴다(eln release checklist). 손 막힘 사유: DEPENDENCY_WAIT 6 · NO_WORK 1 · OWNER_UNKNOWN 1');
      } finally { st.close(); }
    });
  }
});

describe('③ 루프 상대 대기 → 주인으로 재라우팅', () => {
  const WAIT = readWaitingPolicy();
  const seatsOf = (folded: number, answered: number): Map<string, PartyState> => new Map<string, PartyState>([
    ['DSP', { seat: 'DSP', role: 'loop', pane: 'LIVE', since: iso(0), loop: { l0: 'OP', voice: { folded, answered } } }],
    ['CLAUDE-OP', { seat: 'CLAUDE-OP', role: 'other', pane: 'WORKING', since: iso(0) }],
    ['JUD', { seat: 'JUD', role: 'coordinator', pane: 'WORKING', since: iso(0) }],
  ]);
  test('policy: coach seats · loop fold window', () => {
    expect([WAIT.coachSeats, WAIT.coachRouteTo, WAIT.loopFoldWindowMinutes, WAIT.loopFoldMin]).toEqual([['CLAUDE-OP'], 'OP', 60, 2]);
  });
  test('voice tally reads folded / answered voice rows inside the window', () => {
    const since = NOW - 3_600_000;
    expect(voiceTally([
      { at: iso(0.5), kind: 'voice', extra: { folded: true } }, { at: iso(0.2), kind: 'voice', extra: { folded: true } },
      { at: iso(2), kind: 'voice', extra: { folded: false } }, { at: iso(0.1), kind: 'tick' },
    ], since)).toEqual({ folded: 2, answered: 0 });
  });
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const r = rng(seed);
      const waits = shuffle(r, [
        { waiter: 'HAND-29', party: 'DSP', via: '✋ #300101' },
        { waiter: 'HAND-18', party: 'DSP', via: 'block W1' },
        { waiter: 'BRD', party: 'CLAUDE-OP', via: 'request #300120' },
        { waiter: 'HAND-30', party: 'JUD', via: '✋ #300130' },
      ]);
      const folded = detectWaitingOnMissing(waits, null, seatsOf(4, 0), new Date(NOW), WAIT);
      expect(folded.map((f) => [f.waiter, f.party, f.askInstead])).toEqual([['BRD', 'CLAUDE-OP', 'OP'], ['HAND-18', 'DSP', 'OP'], ['HAND-29', 'DSP', 'OP']]);
      expect(folded[1]!.why).toBe('DSP is a loop agent whose voice folded 4 answers and gave none in 60m — it cannot answer (ask its L0 OP)');
      // A loop agent that answers is a fine wait partner; the coach never is.
      const answering = detectWaitingOnMissing(waits, null, seatsOf(4, 1), new Date(NOW), WAIT);
      expect(answering.map((f) => [f.waiter, f.party])).toEqual([['BRD', 'CLAUDE-OP']]);
    });
    test(`seed ${seed} — B case ledger ⊕ mail`, () => {
      const r = rng(seed);
      const st = store(); const root = tmp('wait-cases-');
      try {
        const post = (key: string, to: string, body: string): number | null => appendOnce(st, key, () => ({ from: 'FED-SNAPSHOT', to, body, kind: 'notice', refs: [key] })).mail.id;
        const findings = detectWaitingOnMissing(shuffle(r, [
          { waiter: 'HAND-29', party: 'DSP', via: '✋ #300101' },
          { waiter: 'BRD', party: 'CLAUDE-OP', via: 'request #300120' },
        ]), null, seatsOf(3, 0), new Date(NOW), WAIT);
        const coordinatorOf = (seat: string): string | null => (seat === 'BRD' ? 'OP' : 'DSP');
        const opened = syncWaitingCases(findings, { stateRoot: root, now: new Date(NOW), coordinatorOf, post, policy: WAIT });
        expect([...opened.opened].sort()).toEqual(['wait:BRD>CLAUDE-OP', 'wait:HAND-29>DSP']);
        const hand = st.list('HAND-29', 0, 20);
        expect(hand.length).toBe(1);
        expect(hand[0]!.body.startsWith('[대기 상대 교정] DSP 는 답하지 못한다(')).toBe(true);
        expect(hand[0]!.body.includes('같은 질문을 OP 에 다시 보낸다(eln msg post --to OP). 30분 안에 답이 없으면 이 대기를 놓고 다음 칸으로 간다(eln work next).')).toBe(true);
        expect(st.list('BRD', 0, 20)[0]!.body.includes('같은 질문을 OP 에 다시 보낸다')).toBe(true);
        // Past the SLA: the wait returns to the waiter once, and OP gets the climb once.
        const later = syncWaitingCases(findings, { stateRoot: root, now: new Date(NOW + 31 * 60_000), coordinatorOf, post, policy: WAIT });
        expect([...later.escalated].sort()).toEqual(['wait:BRD>CLAUDE-OP', 'wait:HAND-29>DSP']);
        expect(st.list('HAND-29', 0, 20).filter((m) => m.body.startsWith('[대기 반환 · 30분] HAND-29 waits on DSP')).length).toBe(1);
        const again = syncWaitingCases(findings, { stateRoot: root, now: new Date(NOW + 41 * 60_000), coordinatorOf, post, policy: WAIT });
        expect(again.escalated).toEqual([]);
        expect(st.list('HAND-29', 0, 20).length).toBe(2);
      } finally { st.close(); }
    });
  }
});
