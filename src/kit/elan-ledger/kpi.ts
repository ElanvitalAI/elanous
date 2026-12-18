// kit/elan-ledger/kpi — KPI-TREE-NO-NULL-MEASURE: a null measure is one unmeasured prescription, never a silent green.
import { rxRow, type RxRow } from './rx.js';
import { MIN_MS, type ElanLedgerPolicy } from './policy.js';

// ── KPI-TREE-NO-NULL-MEASURE ─────────────────────────────────────────────────────────────────────────────────────────────
/** Flow KPI receipts count only when their declared kind has an actual proof and the event is not a bulk reclassification. */
export interface KpiReceipt { readonly kind: string; readonly proof?: string | null; readonly bulk?: boolean }
export function countKpiReceipts(receipts: readonly KpiReceipt[], counts: readonly string[]): number {
  return receipts.filter(r => counts.includes(r.kind) && typeof r.proof === 'string' && r.proof.trim().length > 0 && r.bulk !== true).length;
}
export interface KpiTreeNode { readonly stage: string; readonly owner: string; readonly kpi: string; readonly measure: string | null }
/** Pure: every node whose measure is null — or whose measure read null — is unknown (red) → one «unmeasured» Rx per owner·kpi·day. */
export function unmeasuredRx(nodes: readonly KpiTreeNode[], valueOf: (measure: string) => unknown, now: Date, p: ElanLedgerPolicy): RxRow[] {
  const day = now.toISOString().slice(0, 10);
  const out: RxRow[] = [];
  for (const n of nodes) {
    if (!n.kpi) continue;
    const v = n.measure ? valueOf(n.measure) : null;
    if (n.measure && typeof v === 'number' && Number.isFinite(v)) continue;
    const actor = n.owner || p.unmeasured.ownerless;
    out.push(rxRow({ id: `unmeasured:${n.kpi}:${day}`, elan: 'KPI-TREE', kpi: n.kpi,
      symptom: n.measure ? `unmeasured: ${n.stage} · measure ${n.measure} read null` : `unmeasured: ${n.stage} · measure: null on the KPI tree`,
      actor, door: p.unmeasured.door, due: new Date(now.getTime() + p.unmeasured.dueMin * MIN_MS).toISOString(), verify: `${n.kpi} measured` }, now, p));
  }
  return out;
}
