// HAND-RAISE-SEMANTICS ② (대표 11-30 16:3x «왜 손이 들린 상황이 클리어가 안 되나요?») — a blocked seat resumes itself when its ✋ is
// answered on the ledger. HAND-02 (11-30): its ✋ was RESOLVED by TC · COS while the seat still read «⏸ Blocked» — the only door
// back was a structured reply matching the in-memory block (needs-human-push noteArrivals); a resolution on another row of the
// chain, a forwarded copy, or a process that lost its block kept the latch forever («any key resumes» with no key coming).
// The minute ✋ tick (src/tui/entry.ts) asks this reader once per tick while the seat is latched; an answer resumes the seat and
// is injected through the seat-mail door (the same door the pending-question gate uses). Read-only on the ledger.
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { SEAT_MARKS_POLICY_FILE } from '../els/seat-marks.js';
import { canonicalMessageAddress, type MsgStore } from '../msg/msg-store.js';
import { handClosedOn, readHandMail, readHandMailsSince, type HandClosedBy, type HandMail } from '../msg/hand-raise-ladder.js';

export interface BlockAnswer {
  /** The seat's own ✋ (root) the answer closed. */
  readonly handId: number;
  readonly closedBy: Exclude<HandClosedBy, 'escalated'>;
  /** The answering mail (outcome row or reply) — the dedupe key: one answer resumes once. */
  readonly answerId: number;
  readonly by: string;
  readonly text: string;
}

export interface BlockResumePolicy { readonly lookbackMs: number; readonly slackMs: number }

/** graphs/policies/seat-marks.yaml `resume:` — a missing or malformed key throws (the minute tick logs it and keeps the latch). */
export function readBlockResumePolicy(path = SEAT_MARKS_POLICY_FILE): BlockResumePolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as { resume?: { lookback_min?: unknown; slack_sec?: unknown } } | null;
  const lookback = doc?.resume?.lookback_min; const slack = doc?.resume?.slack_sec;
  if (typeof lookback !== 'number' || !(lookback > 0) || typeof slack !== 'number' || !(slack >= 0)) throw new Error(`${path}: resume.lookback_min / resume.slack_sec missing or malformed`);
  return { lookbackMs: lookback * 60_000, slackMs: slack * 1000 };
}

interface AnswerRow { id: number; sender: string; body: string; created_at: string }

/**
 * The answer to the latched block of `seat`: among `mailIds` (the block's ✋ rows this process posted) ⊕ the seat's own ✋ raised
 * since `sinceMs` − lookback, the newest one the ledger shows closed (resolved · rejected · replied) with an answering row written
 * after the latch (`sinceMs`) and newer than `notBeforeId`. Escalated-only and open ✋ are no answer. null = keep waiting.
 */
export function answerToBlockedSeat(store: Pick<MsgStore, 'db'>, input: { seat: string; mailIds?: readonly number[]; sinceMs: number; notBeforeId?: number }, policy: BlockResumePolicy = readBlockResumePolicy()): BlockAnswer | null {
  const seat = canonicalMessageAddress(input.seat);
  const byId = new Map<number, HandMail>();
  for (const id of input.mailIds ?? []) { const h = readHandMail(store, id); if (h) byId.set(h.rootId, h.rootId === h.id ? h : readHandMail(store, h.rootId) ?? h); }
  for (const h of readHandMailsSince(store, input.sinceMs - policy.lookbackMs)) {
    if (h.rootId === h.id && canonicalMessageAddress(h.blockedSeat) === seat && canonicalMessageAddress(h.sender) === seat) byId.set(h.id, h);
  }
  const roots = [...byId.values()].sort((a, b) => b.id - a.id);
  for (const hand of roots) {
    const closed = handClosedOn(store, hand);
    if (closed === null || closed === 'escalated') continue;
    const row = closed === 'replied'
      ? store.db.query(`SELECT id, sender, body, created_at FROM msg_messages WHERE id > ? AND recipient = ? AND reply_to = ?
          AND (refs_json IS NULL OR refs_json NOT LIKE '%"reason:%') ORDER BY id DESC LIMIT 1`).get(hand.id, seat, hand.id) as AnswerRow | null
      : store.db.query(`SELECT id, sender, body, created_at FROM msg_messages WHERE id > ? AND refs_json LIKE ? AND refs_json LIKE ?
          ORDER BY id DESC LIMIT 1`).get(hand.id, `%${JSON.stringify(`hand-of:${hand.id}`)}%`, `%${JSON.stringify(`hand-outcome:${closed === 'resolved' ? 'resolve' : 'reject'}`)}%`) as AnswerRow | null;
    if (!row || (input.notBeforeId !== undefined && row.id <= input.notBeforeId)) continue;
    if (Date.parse(row.created_at) < input.sinceMs - policy.slackMs) continue;
    return { handId: hand.id, closedBy: closed, answerId: row.id, by: row.sender, text: row.body };
  }
  return null;
}

/** The line injected into the resumed seat (seat-mail door): who answered which ✋, then the answer itself. */
export function blockAnswerLine(answer: BlockAnswer): string {
  const body = answer.text.replace(/\s+/gu, ' ').trim().slice(0, 600);
  return `[✋ #${answer.handId} 답 도착 · ${answer.by} · ${answer.closedBy}] 막힘이 풀렸다 — 이 답대로 이어 간다: ${body}`;
}
