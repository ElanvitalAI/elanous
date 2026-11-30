// kit/hand-memory · live — the ledger half of ✋ 답 = 기억 (HAND-ANSWER-MEMORY). Cards and auto-answer rows are rows of the
// EXISTING decision ledger (decisions.jsonl · seat-recorded · append-only hash chain) — no new store. The answer reaches the
// blocked seat as the ladder's own outcome row (hand-outcome:resolve · reply_to = the ✋ root · provenance hand-outcome:<root>,
// so a person who answers first wins and memory writes nothing).
//
// 세 얼굴: 관측 = needhuman.memory-* log events · `eln msg hand memory` / 판단 근거 = index.ts recallAnswer ⊕ inPolicy /
//          수복과 인계 = any failure → null (the ✋ climbs the ladder as before · never throws into the raise path).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import type { MsgStore } from '../../msg/msg-store.js';
import { appendOnce, isCeoOnlyHand, keepsWaiting, readHandMail } from '../../msg/hand-raise-ladder.js';
import {
  autoRecordInput, autoRowOfRecord, cardOfRecord, cardRecordInput, fingerprintOfRefs, inPolicy, memoryAnswerText, normalizeAnswer,
  policyVersionOf, promotionCandidates, readHandMemoryPolicy, recallAnswer, scopeOf, seedCards,
  type AutoAnswerRow, type HandCard, type HandMemoryPolicy, type PromotionCandidate, type SeatRecordLike, type SeedRow,
} from './index.js';

/** The decision ledger as this kit uses it (tests inject a DecisionLedger on a temp state dir). */
export interface HandMemoryLedger {
  records(): SeatRecordLike[];
  record(input: { title: string; decision: string; delegation: string; refs: string[] }): { id: string };
}

export function decisionLedgerPort(policy: HandMemoryPolicy, ledger: DecisionLedger = new DecisionLedger()): HandMemoryLedger {
  const seat = policy.ledgerSeat as Parameters<DecisionLedger['recordSeatDecision']>[0]['seat'];
  return {
    records: () => ledger.seatReport({ seat }),
    record: (input) => ledger.recordSeatDecision({ ...input, seat }),
  };
}

export const cardsOf = (ledger: HandMemoryLedger): HandCard[] => ledger.records().flatMap((r) => { const c = cardOfRecord(r); return c ? [c] : []; });
export const autoRowsOf = (ledger: HandMemoryLedger): AutoAnswerRow[] => ledger.records().flatMap((r) => { const a = autoRowOfRecord(r); return a ? [a] : []; });

/** Append cards whose source is not yet in the ledger (idempotent by `source:`). Returns how many were written. */
export function rememberCards(ledger: HandMemoryLedger, cards: readonly Omit<HandCard, 'id'>[], policy: HandMemoryPolicy): number {
  const known = new Set(cardsOf(ledger).map((c) => c.source));
  let n = 0;
  for (const c of cards) {
    if (known.has(c.source)) continue;
    ledger.record(cardRecordInput(c, policy));
    known.add(c.source);
    n += 1;
  }
  return n;
}

const parseRefs = (json: string | null): string[] => { if (!json) return []; try { const v = JSON.parse(json) as unknown; return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const like = (ref: string): string => `%${JSON.stringify(ref)}%`;
interface Row { id: number; sender: string; body: string; created_at: string; refs_json: string | null; reply_to: number | null }

/**
 * Resolved ✋ roots in the learn window → cards: the root's first answer = an outcome row `hand-outcome:resolve` (not a hold ·
 * not memory's own) or else a reply to the root from another seat that does not keep it waiting. Senders in learn.never_by are
 * never learned (memory does not learn from itself).
 */
export function resolvedHandCards(store: Pick<MsgStore, 'db'>, policy: HandMemoryPolicy, nowMs: number): Omit<HandCard, 'id'>[] {
  const since = new Date(nowMs - policy.learnWindowMs).toISOString();
  const roots = store.db.query(`SELECT id, sender, body, created_at, refs_json, reply_to FROM msg_messages WHERE created_at >= ?
    AND refs_json LIKE '%"block:%' AND refs_json LIKE '%"reason:%' AND refs_json NOT LIKE '%"hand-escalated-from:%' ORDER BY id ASC`).all(since) as Row[];
  const out: Omit<HandCard, 'id'>[] = [];
  for (const root of roots) {
    const refs = parseRefs(root.refs_json);
    const of = refs.find((r) => r.startsWith('hand-of:'));
    if (of && Number(of.slice(8)) !== root.id) continue;
    const outcomes = store.db.query(`SELECT id, sender, body, created_at, refs_json, reply_to FROM msg_messages WHERE id > ? AND refs_json LIKE ?
      AND (refs_json LIKE ? OR refs_json LIKE ?) ORDER BY id ASC LIMIT 5`).all(root.id, like(`hand-of:${root.id}`), like('hand-outcome:resolve'), like('hand-outcome:reject')) as Row[];
    let answer: Row | undefined;
    for (const o of outcomes) {
      const orefs = parseRefs(o.refs_json);
      if (orefs.includes('hand-outcome:reject')) break;
      if (!keepsWaiting(o.body, orefs)) { answer = o; break; }
    }
    if (!answer && !outcomes.length) {
      const replies = store.db.query(`SELECT id, sender, body, created_at, refs_json, reply_to FROM msg_messages WHERE reply_to = ? AND sender <> ? ORDER BY id ASC LIMIT 5`).all(root.id, root.sender) as Row[];
      answer = replies.find((r) => { const rr = parseRefs(r.refs_json); return !keepsWaiting(r.body, rr) && !rr.some((x) => x.startsWith('reason:')); });
    }
    if (!answer) continue;
    const arefs = parseRefs(answer.refs_json);
    if (arefs.some((r) => r.startsWith('hand-memory:')) || policy.neverLearnBy.includes(answer.sender.toUpperCase())) continue;
    const text = normalizeAnswer(answer.body);
    if (!text) continue;
    out.push({ fingerprint: fingerprintOfRefs(root.sender, refs, policy), answer: text, answeredBy: answer.sender.toUpperCase(),
      answeredAt: new Date(Date.parse(answer.created_at)).toISOString(), source: `msg:${root.id}` });
  }
  return out;
}

export interface MemoryAnswerDeps {
  readonly policy: HandMemoryPolicy;
  readonly ledger: HandMemoryLedger;
  readonly now: () => number;
  /** origin/main HEAD (the code that answered) — the auto-answer row's HEAD. */
  readonly head: () => string;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export type MemoryAnswerResult =
  | { readonly kind: 'answered'; readonly text: string; readonly mailId: number; readonly row: AutoAnswerRow; readonly decisionId: string }
  | { readonly kind: 'skipped'; readonly why: string };

const safeLog = (deps: Pick<MemoryAnswerDeps, 'log'>, event: string, data: Record<string, unknown>): void => { try { deps.log?.(event, data); } catch { /* observation never breaks the raise */ } };

/**
 * ✋ #msgId was just raised: learn the window's resolved ✋, then — in policy and with one remembered answer — answer it from
 * memory before anyone else: the ladder outcome row (reply_to the root · from policy.actor · refs name the card and its
 * source) ⊕ the auto-answer row in the decision ledger ⊕ the receiver's copy acked (the ✋ never waits in a person's queue).
 */
export function answerFromMemory(store: MsgStore, msgId: number, deps: MemoryAnswerDeps): MemoryAnswerResult {
  const { policy } = deps;
  const hand = readHandMail(store, msgId);
  if (!hand) return { kind: 'skipped', why: 'not a ✋ mail' };
  if (hand.rootId !== hand.id) return { kind: 'skipped', why: 'not the root ✋' };
  const refs = hand.refs ?? [];
  const fingerprint = fingerprintOfRefs(hand.blockedSeat, refs, policy);
  const scope = scopeOf(fingerprint);
  const verdict = inPolicy({ fingerprint, refs, ceoOnly: isCeoOnlyHand(hand) }, policy);
  if (!verdict.ok) { safeLog(deps, 'needhuman.memory-out-of-policy', { msgId, scope, why: verdict.why }); return { kind: 'skipped', why: verdict.why }; }
  const nowMs = deps.now();
  rememberCards(deps.ledger, resolvedHandCards(store, policy, nowMs), policy);
  const recall = recallAnswer(fingerprint, cardsOf(deps.ledger), { nowMs, keepsWaiting: (t) => keepsWaiting(t, []) }, policy);
  if (recall.kind !== 'answer') { safeLog(deps, 'needhuman.memory-miss', { msgId, scope, recall: recall.kind }); return { kind: 'skipped', why: recall.kind }; }
  const text = memoryAnswerText(recall);
  const written = appendOnce(store, `hand-outcome:${hand.rootId}`, () => ({
    from: policy.actor, to: hand.blockedSeat, kind: 'reply', intent: 'decision', replyTo: hand.rootId,
    ...(hand.correlationId ? { correlationId: hand.correlationId } : {}),
    refs: ['hand-outcome:resolve', `hand-of:${hand.rootId}`, `hand-msg:${hand.id}`, `hand-memory:${recall.card.id}`, `hand-memory-source:${recall.card.source}`],
    body: `[✋ RESOLVED · ${policy.actor} · 기억] ${text}`,
  }));
  if (!written.fresh) return { kind: 'skipped', why: `already answered (#${written.mail.id})` };
  const row: AutoAnswerRow = { scope, action: 'resolve', policyVersion: policyVersionOf(policy), head: deps.head(), actor: policy.actor, sourceDecisionId: recall.card.id, handMsgId: hand.id };
  // The outcome row is the answer (already delivered); a ledger write failure is observed, never turned into «no answer».
  let decisionId = '';
  try { decisionId = deps.ledger.record(autoRecordInput(row, recall.answer)).id; }
  catch (error) { safeLog(deps, 'needhuman.memory-ledger-failed', { msgId, scope, error: String(error).slice(0, 200) }); }
  try { if (store.messageStatus(hand.receiver, hand.id) === 'delivered') store.ackMessage(hand.receiver, hand.id, 'acked'); } catch { /* the outcome row already closes the ✋ */ }
  safeLog(deps, 'needhuman.memory-answered', { msgId, scope, card: recall.card.id, source: recall.card.source, mailId: written.mail.id, decisionId });
  return { kind: 'answered', text: written.mail.body, mailId: written.mail.id, row, decisionId };
}

// ── live wiring ────────────────────────────────────────────────────────────────────────────────────────────────────

const REPO_ROOT = resolve(import.meta.dir, '../../..');

export function repoHead(cwd = REPO_ROOT): string {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 2000 }).trim() || 'unknown'; } catch { return 'unknown'; }
}

/** The production deps (operating decision ledger · the shipped policy · wall clock · this checkout's HEAD). */
export function liveMemoryDeps(log?: MemoryAnswerDeps['log']): MemoryAnswerDeps {
  const policy = readHandMemoryPolicy();
  return { policy, ledger: decisionLedgerPort(policy), now: () => Date.now(), head: () => repoHead(), ...(log ? { log } : {}) };
}

/** The raise path's hook (needs-human-wiring answerOf): the memory's answer text, or null. Never throws. */
export function memoryAnswerForRaise(store: MsgStore, msgId: number, log?: MemoryAnswerDeps['log']): string | null {
  try {
    const r = answerFromMemory(store, msgId, liveMemoryDeps(log));
    return r.kind === 'answered' ? r.text : null;
  } catch (error) {
    try { log?.('needhuman.memory-failed', { msgId, error: String(error).slice(0, 200) }); } catch { /* fail-open */ }
    return null;
  }
}

/** Seed: the 11-28 hands ledger (policy seed.file under the seat-state root) → cards. */
export function seedFromFile(ledger: HandMemoryLedger, policy: HandMemoryPolicy, seatStateRoot: string): { read: number; cards: number; written: number } {
  const file = join(seatStateRoot, policy.seed.file);
  if (!existsSync(file)) throw new Error(`hand memory seed: no ${file}`);
  const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as SeedRow]; } catch { return []; } });
  const cards = seedCards(rows, policy);
  return { read: rows.length, cards: cards.length, written: rememberCards(ledger, cards, policy) };
}

export interface MemoryReport { readonly cards: number; readonly scopes: number; readonly autoAnswers: number; readonly promotions: readonly PromotionCandidate[] }

export function memoryReport(ledger: HandMemoryLedger, policy: HandMemoryPolicy): MemoryReport {
  const cards = cardsOf(ledger);
  return { cards: cards.length, scopes: new Set(cards.map((c) => scopeOf(c.fingerprint))).size, autoAnswers: autoRowsOf(ledger).length, promotions: promotionCandidates(cards, policy) };
}
