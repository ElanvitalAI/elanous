// kit/decision-routing/op-inbound — the OP inbox volume KPI (COS-LOOP-V4 · DECISION-TIERS §10–§11 «KPI 맹점»).
//
// S: COS's own KPIs (mail-queue.json) count only what went through COS. 12-02 00:00~14:50: `--to OP` listed 2153 rows, 1878 of them
//    already forwarded to COS (stored recipient COS · ref forwarded-from:OP) — OP's real box was 275 (≈ 440/day), ~95 of them
//    bypassing the doorkeeper (RLA 69 · CLAUDE-OP · SIGNAL-DIGEST …).
// A: one pure count over the msg store rows — stored recipient = OP (the COS-forwarded rows are COS's, not OP's) · bypass = OP mail
//    that did not come through the doorkeeper (not from the digest senders, not OP's own, not a crown directive / human origin).
//    Shared by the COS tick (op_inbound_total_per_day · agent.yaml kpis) and `eln fed kpi` (DECISION-TIERS PR2 imports this file).
export interface InboundMail {
  readonly id: number; readonly from: string; readonly to: string; readonly createdAt: string;
  readonly crownDirective?: unknown; readonly origin?: { readonly kind?: string } | null;
}
export interface OpInbound { readonly total: number; readonly bypass: number; readonly perDay: number; readonly bypassShare: number | null; readonly topBypass: readonly string[] }

/** The doorkeeper's digest voices — their mail to OP is the door working, never a bypass. */
export const DOORKEEPER_SENDERS: ReadonlySet<string> = new Set(['COS', 'SIGNAL-DIGEST']);

/** Pure: OP's inbound in [startMs, nowMs] · perDay = projected to 24 h (a window under one minute counts as one minute). */
export function opInbound(mails: readonly InboundMail[], nowMs: number, startMs: number, op = 'OP', doorkeepers: ReadonlySet<string> = DOORKEEPER_SENDERS): OpInbound {
  const rows = mails.filter(m => m.to === op && Date.parse(m.createdAt) >= startMs && Date.parse(m.createdAt) <= nowMs);
  const by = new Map<string, number>(); let bypass = 0;
  for (const m of rows) {
    if (doorkeepers.has(m.from) || m.from === op || m.crownDirective || m.origin?.kind === 'human') continue;
    bypass++; by.set(m.from, (by.get(m.from) ?? 0) + 1);
  }
  const hours = Math.max((nowMs - startMs) / 3_600_000, 1 / 60);
  return {
    total: rows.length, bypass, perDay: Math.round(rows.length / hours * 24),
    bypassShare: rows.length ? Math.round(bypass / rows.length * 1000) / 1000 : null,
    topBypass: [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([f, n]) => `${f} ${n}`),
  };
}
