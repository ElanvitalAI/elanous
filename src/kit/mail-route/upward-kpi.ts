// KIT mail-route · upward-mail KPI (UPWARD-MAIL-SUBCOORD-FIRST ④) — is the upward cadence actually down?
//   per sub-coordinator: mails it sent UP to the HQ (delivered ⊕ decisions via the COS door ⊕ folded into the 30-min card ⊕ bus status lines instead) against
//   what it closed in its own area (answers to non-HQ seats · ✋ outcomes · hand mail it absorbed) — lower ratio is better
//   per hand: direct mail to the HQ that is not urgent (target 0) · the HQ's inbound per hour
// Read-only over the msg ledger; `eln msg upward-kpi --record` appends one JSON line to the KPI ledger (upward-mail.yaml kpi.ledger).
import { isMachineSender } from '../../msg/op-machine-digest.js';
import { upwardRoleOf, upwardUrgent, UPWARD_DECISION_REF, UPWARD_FOLD_REF, UPWARD_ROUTED_FROM_REF, type UpwardLadder, type UpwardMailPolicy } from './upward-mail.js';

export interface UpwardKpiSub {
  readonly seat: string;
  /** Rows it delivered to the HQ (any kind). */
  readonly toHq: number;
  /** (a) decision-shaped rows the COS door took to its important lane. */
  readonly decisions: number;
  /** (b) rows parked into the HQ 30-min card. */
  readonly folded: number;
  /** Status posts that became a bus line in its own space. */
  readonly busStatus: number;
  /** Answers to non-HQ seats ⊕ ✋ outcomes it gave. */
  readonly closed: number;
  /** Hand mail to the HQ that the door rerouted to it. */
  readonly absorbed: number;
  /** (toHq + decisions + folded) / max(1, closed + absorbed) — lower is better. */
  readonly upRatio: number;
}

export interface UpwardKpi {
  readonly at: string;
  readonly windowMin: number;
  readonly hq: string;
  readonly hqInbound: number;
  readonly hqInboundPerHour: number;
  readonly subs: readonly UpwardKpiSub[];
  /** Hands that wrote to the HQ directly in the window: non-urgent (target 0) and urgent (allowed). */
  readonly handsDirect: ReadonlyArray<{ readonly seat: string; readonly nonUrgent: number; readonly urgent: number }>;
  readonly handsDirectNonUrgent: number;
}

interface Row { sender: string; recipient: string; kind: string | null; intent: string | null; priority: number | null; crown: string | null; refs: string | null; replyTo: number | null; body: string }
type Db = { query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown } };

const parseRefs = (raw: string | null): string[] => { try { const v = JSON.parse(raw ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };
const hasColumn = (db: Db, col: string): boolean => { try { return (db.query('PRAGMA table_info(msg_messages)').all() as Array<{ name: string }>).some((c) => c.name === col); } catch { return false; } };

/** Read the KPI over a msg ledger. `busStatusOf(seat, sinceIso)` counts that seat's upward bus lines (null = 0). Never throws on a missing table. */
export function readUpwardKpi(db: Db, p: UpwardMailPolicy, input: { readonly nowMs: number; readonly windowMin: number; readonly ladder?: UpwardLadder | null; readonly busStatusOf?: ((seat: string, sinceIso: string) => number) | null }): UpwardKpi {
  const since = new Date(input.nowMs - input.windowMin * 60_000).toISOString();
  const col = (name: string, as: string): string => (hasColumn(db, name) ? `${name} AS ${as}` : `NULL AS ${as}`);
  let rows: Row[] = [];
  try {
    rows = db.query(`SELECT sender, recipient, kind, reply_to AS replyTo, body, ${col('intent', 'intent')}, ${col('priority', 'priority')}, ${col('crown_directive', 'crown')}, ${col('refs_json', 'refs')}
      FROM msg_messages WHERE created_at >= ?`).all(since) as Row[];
  } catch { rows = []; }
  const ladder: UpwardLadder = input.ladder ?? { parentOf: () => null };
  const roleCache = new Map<string, ReturnType<typeof upwardRoleOf>>();
  const roleOf = (seat: string) => { let r = roleCache.get(seat); if (!r) { r = upwardRoleOf(p, seat, ladder); roleCache.set(seat, r); } return r; };
  const toHq = rows.filter((r) => r.recipient === p.hq);
  const pending = (() => { try { return db.query('SELECT sender, COUNT(*) AS n FROM msg_op_digest_pending WHERE created_at >= ? AND refs_json LIKE ? GROUP BY sender').all(since, `%${JSON.stringify(UPWARD_FOLD_REF)}%`) as Array<{ sender: string; n: number }>; } catch { return []; } })();
  const subSeats = new Set<string>([...p.subCoordinators, ...rows.map((r) => r.sender).filter((s) => roleOf(s) === 'sub-coordinator')]);
  const subs: UpwardKpiSub[] = [...subSeats].sort().map((seat) => {
    const up = toHq.filter((r) => r.sender === seat).length;
    const folded = pending.find((x) => x.sender === seat)?.n ?? 0;
    const decisions = rows.filter((r) => r.sender === seat && r.recipient !== p.hq && parseRefs(r.refs).includes(UPWARD_DECISION_REF)).length;
    const closed = rows.filter((r) => r.sender === seat && r.recipient !== p.hq && (r.replyTo !== null || parseRefs(r.refs).some((x) => x.startsWith('hand-outcome:')))).length;
    const absorbed = rows.filter((r) => r.recipient === seat && parseRefs(r.refs).some((x) => x.startsWith(UPWARD_ROUTED_FROM_REF))).length;
    const busStatus = (() => { try { return input.busStatusOf?.(seat, since) ?? 0; } catch { return 0; } })();
    return { seat, toHq: up, decisions, folded, busStatus, closed, absorbed, upRatio: Math.round(((up + decisions + folded) / Math.max(1, closed + absorbed)) * 100) / 100 };
  });
  const hands = new Map<string, { nonUrgent: number; urgent: number }>();
  for (const r of toHq) {
    if (isMachineSender(r.sender) || roleOf(r.sender) !== 'hand') continue;
    const urgent = upwardUrgent(p, { from: r.sender, to: r.recipient, body: r.body, kind: r.kind, intent: r.intent, priority: r.priority, crownDirective: r.crown, refs: parseRefs(r.refs), replyTo: r.replyTo });
    const h = hands.get(r.sender) ?? { nonUrgent: 0, urgent: 0 };
    if (urgent || r.replyTo !== null) h.urgent += 1; else h.nonUrgent += 1;
    hands.set(r.sender, h);
  }
  const handsDirect = [...hands.entries()].map(([seat, h]) => ({ seat, ...h })).sort((a, b) => b.nonUrgent - a.nonUrgent || a.seat.localeCompare(b.seat));
  return {
    at: new Date(input.nowMs).toISOString(), windowMin: input.windowMin, hq: p.hq, hqInbound: toHq.length,
    hqInboundPerHour: Math.round((toHq.length / (input.windowMin / 60)) * 10) / 10,
    subs, handsDirect, handsDirectNonUrgent: handsDirect.reduce((n, h) => n + h.nonUrgent, 0),
  };
}

/** Human lines for `eln msg upward-kpi`. Pure. */
export function upwardKpiLines(k: UpwardKpi): string[] {
  return [
    `${k.hq} 수신 ${k.hqInbound} (${k.windowMin}분) · ${k.hqInboundPerHour}/h · 손 직접(비긴급) ${k.handsDirectNonUrgent} (목표 0)`,
    ...k.subs.map((s) => `  ${s.seat}: 위로 ${s.toHq} · 결정(COS) ${s.decisions} · 묶음 ${s.folded} · 버스 ${s.busStatus} · 영역에서 닫음 ${s.closed} · 받아 처리 ${s.absorbed} · 비율 ${s.upRatio}`),
    ...k.handsDirect.map((h) => `  손 ${h.seat}: ${k.hq} 직접 비긴급 ${h.nonUrgent} · 긴급/답 ${h.urgent}`),
  ];
}
