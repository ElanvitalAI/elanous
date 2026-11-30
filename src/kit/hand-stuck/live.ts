// kit/hand-stuck live — STANDING-DECISION-EXPIRY over the real mail ledger (board-steward tick · every 10 min · effects only
// when `live`). Reads decision rows read-only, writes each mail once by provenance key (appendOnce), and closes a lapsed
// decision in the ledger (`retract` = its expiry becomes now, so no unread read serves it again).
import { appendOnce } from '../../msg/hand-raise-ladder.js';
import type { MsgStore } from '../../msg/msg-store.js';
import { citedIds, decisionSweep, hourKey, reviewCard, withdrawalLine, type DecisionRow, type HandBlockIn, type HandStuckPolicy } from './index.js';

export interface StandingSweepResult {
  /** `#id→SEAT` per withdrawal mail written (or due, in shadow). */
  readonly expired: readonly string[];
  /** The OP line («결정이 막는 손 N — …») · '' when none. */
  readonly line: string;
  /** `#id` per review card written (or due). */
  readonly review: readonly string[];
}

/** Decision rows: kind `decision` inside the lookback ⊕ any row a hand's block cites (an old standing order). Read-only. */
export function readDecisionRows(store: Pick<MsgStore, 'db'>, hands: readonly HandBlockIn[], nowMs: number, policy: HandStuckPolicy): DecisionRow[] {
  const since = new Date(nowMs - policy.decision.lookbackH * 3_600_000).toISOString();
  const cited = [...new Set(hands.flatMap((h) => [...(h.state?.toUpperCase() === 'BLOCKED' ? citedIds(h.detail) : []), ...(h.blockTexts ?? []).flatMap(citedIds)]))].slice(0, 200);
  const cols = 'id, sender, recipient, kind, created_at, expires_at, body';
  type Row = { id: number; sender: string; recipient: string; kind: string | null; created_at: string; expires_at: string | null; body: string };
  const rows = new Map<number, Row>();
  for (const r of store.db.query(`SELECT ${cols} FROM msg_messages WHERE kind = 'decision' AND created_at >= ? ORDER BY id DESC LIMIT 500`).all(since) as Row[]) rows.set(r.id, r);
  if (cited.length) for (const r of store.db.query(`SELECT ${cols} FROM msg_messages WHERE id IN (${cited.map(() => '?').join(',')})`).all(...cited) as Row[]) rows.set(r.id, r);
  return [...rows.values()].map((r) => ({ id: r.id, sender: r.sender, recipient: r.recipient, kind: r.kind, createdAt: r.created_at, expiresAt: r.expires_at, body: r.body }));
}

/** Was this key written — a delivered row, or a machine mail parked for OP's digest (msg_op_digest_pending · SIGNAL-DIET)? */
function sent(store: MsgStore, key: string): boolean {
  if (store.findByProvenanceKey(key)) return true;
  try { return store.db.query('SELECT 1 FROM msg_op_digest_pending WHERE provenance_key = ? LIMIT 1').get(key) !== null; } catch { return false; }
}

/** One sweep: withdraw lapsed decisions · OP line per hour · review cards. Shadow (`live` false) writes nothing. */
export function sweepStandingDecisions(store: MsgStore, hands: readonly HandBlockIn[], opts: { nowMs: number; policy: HandStuckPolicy; live: boolean; isDecider: (seat: string) => boolean; to?: string }): StandingSweepResult {
  const { nowMs, policy, live } = opts; const op = (opts.to ?? 'OP').toUpperCase(); const from = policy.decision.sender;
  const r = decisionSweep(readDecisionRows(store, hands, nowMs, policy), hands, nowMs, policy, opts.isDecider);
  const expired: string[] = []; const review: string[] = [];
  for (const e of r.expired) {
    const line = withdrawalLine(e.row, policy);
    let wrote = false;
    for (const to of e.notify) {
      const key = `decision-expired:${e.row.id}:${to}`;
      if (sent(store, key)) continue;
      expired.push(`#${e.row.id}→${to}`);
      if (!live) continue;
      appendOnce(store, key, () => ({ from, to, body: line, kind: 'coord', intent: 'info', refs: [`decision:${e.row.id}`, 'decision-expired'] }));
      wrote = true;
    }
    // Close it in the ledger once: an expiry still ahead (or none) becomes now, so unread reads stop serving it.
    if (live && wrote && (!e.row.expiresAt || Date.parse(e.row.expiresAt) > nowMs)) { try { store.retract(e.row.id, op, new Date(nowMs)); } catch { /* the withdrawal mail stands */ } }
  }
  if (r.line) {
    const key = `decision-blocks:${hourKey(nowMs)}`;
    if (live) appendOnce(store, key, () => ({ from, to: op, body: `[결정이 막는 손] ${r.line}`, kind: 'board-notice', intent: 'info', refs: [key, 'board-steward'] }));
  }
  for (const b of r.review) {
    const key = `decision-review:${b.row.id}`;
    if (sent(store, key)) continue;
    review.push(`#${b.row.id}`);
    if (live) appendOnce(store, key, () => ({ from, to: op, body: reviewCard(b), kind: 'request', intent: 'decision', refs: [key, `decision:${b.row.id}`, ...b.hands.map((h) => `seat:${h}`)] }));
  }
  return { expired, line: r.line, review };
}
