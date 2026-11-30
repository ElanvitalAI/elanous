// SIM HAND-ANSWER-MEMORY — sim world edge seeds 1 · 2 · 3 · 4 · 5 × two engines, synthetic ✋ events (done-when by synthesis):
//   A = the pure memory (kit/hand-memory/index.ts: cards in memory · recall · promotion · policy)
//   B = the live raise path: a temp mail ledger ⊕ a temp decision ledger ⊕ the real TUI ✋ push (createNeedsHumanPush) whose
//       answerOf is the production order (by-reference answer, else memory) ⊕ the real ladder outcome (applyHandOutcome)
// Scenes: ① a resolved ✋ → card 1 · the same fingerprint from another seat of that shape → memory answers first (출처) · ✋ open in
//         front of a person 0 · CEO card 0   ② the same answer 3 times → promotion candidate 1   ③ out of policy → auto answer 0.
// Expectations are independent literals (rule 11).
import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { MsgStore } from '../../msg/msg-store.js';
import { applyHandOutcome, buildFederationLadder, openHands } from '../../msg/hand-raise-ladder.js';
import { handAskAnswer } from '../mail-route/hand-dedupe.js';
import { createNeedsHumanPush } from '../../tui/needs-human-push.js';
import type { BlockReason } from '../../agent-events/protocol.js';
import { fingerprintOf, inPolicy, promotionCandidates, readHandMemoryPolicy, recallAnswer, type HandCard } from './index.js';
import { answerFromMemory, autoRowsOf, cardsOf, decisionLedgerPort, rememberCards, type HandMemoryLedger } from './live.js';

const policy = readHandMemoryPolicy();
const root = mkdtempSync(join(tmpdir(), 'hand-memory-sim-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { setSystemTime(); });
const T0 = Date.parse('2026-11-30T09:00:00.000Z');
const ONE_MINUTE = 60_000;
const SEEDS = [1, 2, 3, 4, 5] as const;
const ladder = buildFederationLadder({ spaces: [{ coordinator: 'TC', seats: ['TC'] }, { coordinator: 'OP', seats: ['OP'] }] });

/** mulberry32 — a seed picks the role, the cell and the words; nothing else changes between seeds. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
interface World { role: string; cell: string; answer: string; seats: string[] }
function world(seed: number): World {
  const r = rng(seed);
  const role = ['TC-H-CX', 'TC-H-POOL', 'TC-H-CC'][Math.floor(r() * 3)]!;
  const cell = ['LAND-QUEUE-1', 'RELEASE-DEV-BUMP', 'TSC-AFFECTED-ROOTS-1', 'DRAFT-ZERO'][Math.floor(r() * 4)]!;
  const answer = ['eln work who 로 작성자를 보고 살아 있는 수행선이 없으면 기존 가지에서 이어서 하라', '영수는 원장에 있다 · 같은 HEAD 영수로 진행하라', '다음 칸으로 넘어가라 · eln work next'][Math.floor(r() * 3)]!;
  return { role, cell, answer: `${answer} (seed ${seed})`, seats: [1, 2, 3, 4].map((n) => `${role}-${n + Math.floor(r() * 5) * 10}`) };
}

let n = 0;
function liveWorld(): { store: MsgStore; ledger: HandMemoryLedger } {
  n += 1;
  const store = new MsgStore(join(root, `m${n}.db`));
  return { store, ledger: decisionLedgerPort(policy, new DecisionLedger({ stateDir: join(root, `s${n}`) })) };
}

/** One seat's TUI ✋ push on the temp ledgers — answerOf in the production order (by reference, else memory). */
function seatPush(store: MsgStore, ledger: HandMemoryLedger, seat: string, cell: string) {
  const resumed: string[] = []; const ceo: string[] = [];
  const push = createNeedsHumanPush({
    seat: () => seat, paneId: () => 'p1', coordinatorOf: () => 'TC', cellOf: () => cell,
    postMail: (env) => store.post(env, { dedupe: true }).id,
    raiseDecision: (c) => { ceo.push(c.title); }, resumeWith: (t) => { resumed.push(t); },
    setTimer: () => null, clearTimer: () => undefined,
    answerOf: (msgId, s) => {
      const by = handAskAnswer(store, msgId, s)?.body;
      if (by) return by;
      const r = answerFromMemory(store, msgId, { policy, ledger, now: () => Date.now(), head: () => 'sim-head' });
      return r.kind === 'answered' ? r.text : null;
    },
  });
  return { push, resumed, ceo };
}
const lastHandOf = (store: MsgStore, seat: string): number =>
  (store.db.query(`SELECT id FROM msg_messages WHERE sender = ? AND refs_json LIKE '%"block:%' ORDER BY id DESC LIMIT 1`).get(seat) as { id: number }).id;
const receiverOf = (store: MsgStore, id: number): string => (store.db.query('SELECT recipient FROM msg_messages WHERE id = ?').get(id) as { recipient: string }).recipient;
const openInFront = (store: MsgStore): number => openHands(store, { now: Date.now(), ladder }).length;

describe('SIM HAND-ANSWER-MEMORY — seeds 1 · 2 · 3 · 4 · 5 · engines A (pure memory) · B (live raise path)', () => {
  for (const seed of SEEDS) {
    const w = world(seed);
    const fp = fingerprintOf({ seat: w.seats[0]!, reason: 'DEPENDENCY_WAIT', cell: w.cell }, policy);

    test(`seed ${seed} · A · ① resolved ✋ → card 1 → same fingerprint answered by memory (출처) · ② 3 same → promotion 1 · ③ out of policy → 0`, () => {
      const first: HandCard = { id: 'SD-1', fingerprint: fp, answer: w.answer, answeredBy: 'TC', answeredAt: new Date(T0).toISOString(), source: 'msg:1' };
      const cards = [first];
      expect(cards.length).toBe(1);
      const again = fingerprintOf({ seat: w.seats[1]!, reason: 'DEPENDENCY_WAIT', cell: w.cell }, policy);
      expect(inPolicy({ fingerprint: again, refs: [], ceoOnly: false }, policy).ok).toBe(true);
      const r = recallAnswer(again, cards, { nowMs: T0 + 5 * ONE_MINUTE, keepsWaiting: () => false }, policy);
      expect(r.kind === 'answer' && r.card.answeredBy === 'TC' && r.answer === w.answer).toBe(true);
      const three = [first, { ...first, id: 'SD-2', source: 'msg:2' }, { ...first, id: 'SD-3', source: 'msg:3', answeredBy: 'OP' }];
      expect(promotionCandidates(three, policy).length).toBe(1);
      const out = fingerprintOf({ seat: w.seats[2]!, reason: 'HUMAN_DECISION', cell: w.cell }, policy);
      expect(inPolicy({ fingerprint: out, refs: [], ceoOnly: true }, policy).ok).toBe(false);
    });

    test(`seed ${seed} · B · ① resolved ✋ → card 1 · same fingerprint → memory answers first with 출처 · open ✋ in front of a person 0 · CEO card 0`, () => {
      const { store, ledger } = liveWorld();
      try {
        setSystemTime(new Date(T0));
        const a = seatPush(store, ledger, w.seats[0]!, w.cell);
        a.push.blocked('DEPENDENCY_WAIT' as BlockReason, '기존 작성자의 결과를 기다린다');
        const firstId = lastHandOf(store, w.seats[0]!);
        expect(a.resumed).toEqual([]);                                // no memory yet → the ✋ is in front of its receiver
        expect(openInFront(store)).toBe(1);
        setSystemTime(new Date(T0 + 3 * ONE_MINUTE));
        applyHandOutcome(store, { msgId: firstId, action: 'resolve', text: w.answer }, { ladder, now: () => Date.now(), raiseDecision: () => undefined });
        expect(openInFront(store)).toBe(0);

        setSystemTime(new Date(T0 + 20 * ONE_MINUTE));
        const b = seatPush(store, ledger, w.seats[1]!, w.cell);
        b.push.blocked('DEPENDENCY_WAIT' as BlockReason, '기존 작성자의 결과를 기다린다');
        expect(cardsOf(ledger).length).toBe(1);                       // the resolved ✋ became one card
        expect(b.resumed.length).toBe(1);                             // memory answered before any person
        expect(b.resumed[0]!.includes(w.answer)).toBe(true);
        expect(b.resumed[0]!.includes(`출처 ${receiverOf(store, firstId)} `)).toBe(true);
        expect(openInFront(store)).toBe(0);                           // nothing waits in front of a person
        expect([...a.ceo, ...b.ceo]).toEqual([]);
        const auto = autoRowsOf(ledger);
        expect(auto.length).toBe(1);
        expect(auto[0]!.action).toBe('resolve');
        expect(auto[0]!.actor).toBe('COS');
        expect(auto[0]!.head).toBe('sim-head');
        expect(auto[0]!.sourceDecisionId).toBe(cardsOf(ledger)[0]!.id);
        expect(auto[0]!.scope).toBe(`hand:${w.role}|${w.cell}|DEPENDENCY_WAIT`);
        // the memory's own answer is never learned back (still one card)
        setSystemTime(new Date(T0 + 25 * ONE_MINUTE));
        rememberCards(ledger, [], policy);
        const c = seatPush(store, ledger, w.seats[2]!, w.cell);
        c.push.blocked('DEPENDENCY_WAIT' as BlockReason, '기존 작성자의 결과를 기다린다');
        expect(cardsOf(ledger).length).toBe(1);
        expect(c.resumed.length).toBe(1);
      } finally { store.close(); }
    });

    test(`seed ${seed} · B · ② the same answer 3 times → promotion candidate 1`, () => {
      const { store, ledger } = liveWorld();
      try {
        setSystemTime(new Date(T0));
        const ids = w.seats.slice(0, 3).map((seat) => { seatPush(store, ledger, seat, w.cell).push.blocked('DEPENDENCY_WAIT' as BlockReason, '결과를 기다린다'); return lastHandOf(store, seat); });
        setSystemTime(new Date(T0 + 4 * ONE_MINUTE));
        for (const id of ids) applyHandOutcome(store, { msgId: id, action: 'resolve', text: w.answer }, { ladder, now: () => Date.now(), raiseDecision: () => undefined });
        setSystemTime(new Date(T0 + 10 * ONE_MINUTE));
        const d = seatPush(store, ledger, w.seats[3]!, w.cell);
        d.push.blocked('DEPENDENCY_WAIT' as BlockReason, '결과를 기다린다');
        expect(cardsOf(ledger).length).toBe(3);
        expect(promotionCandidates(cardsOf(ledger), policy).length).toBe(1);
        expect(d.resumed.length).toBe(1);
      } finally { store.close(); }
    });

    test(`seed ${seed} · B · ③ out of policy (direction call · same fingerprint card exists) → auto answer 0 · the ✋ stays with a person`, () => {
      const { store, ledger } = liveWorld();
      try {
        setSystemTime(new Date(T0));
        const outFp = fingerprintOf({ seat: w.seats[0]!, reason: 'HUMAN_DECISION', cell: w.cell }, policy);
        rememberCards(ledger, [{ fingerprint: outFp, answer: w.answer, answeredBy: 'OP', answeredAt: new Date(T0 - ONE_MINUTE).toISOString(), source: 'seed:1' }], policy);
        const e = seatPush(store, ledger, w.seats[1]!, w.cell);
        e.push.blocked('HUMAN_DECISION' as BlockReason, '방향 결정이 필요하다');
        const id = lastHandOf(store, w.seats[1]!);
        expect(e.resumed).toEqual([]);
        expect(autoRowsOf(ledger).length).toBe(0);
        expect(openInFront(store)).toBe(1);
        expect(answerFromMemory(store, id, { policy, ledger, now: () => Date.now(), head: () => 'sim-head' }).kind).toBe('skipped');
      } finally { store.close(); }
    });
  }
});
