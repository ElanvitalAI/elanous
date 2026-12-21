// GUARDIAN-CAPACITY-DOOR — this month's estimated machine spend from the lease ledger, against the monthly cap
// (graphs/policies/res-budget.yaml · 대표 12-01 «VM 예산 한 달 300만 원 안»).
//
// 세 얼굴: 관측 = `eln res spend [--json]` (the resource door's budget step and the status sheet read it) / 판단 근거 = the lease
//   rows (rate × hours inside the month) ⊕ res-budget.yaml / 수복과 인계 = an unreadable policy → capKrw null (the door then
//   refuses to start machines and cards OP — an unknown budget is not «under»).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveVmCap } from '../kit/ops-values/reader.js';
import type { Lease } from './burst.js';

const REPO = resolve(import.meta.dir, '../..');
export const RES_BUDGET_PATH = join(REPO, 'graphs', 'policies', 'res-budget.yaml');

export interface ResBudget { readonly monthlyCapKrw: number; readonly usdKrw: number }
export interface MonthSpend {
  readonly month: string; readonly estUsd: number; readonly estKrw: number; readonly capKrw: number | null; readonly usdKrw: number | null;
  readonly leases: number; readonly source: 'lease-estimate';
  readonly top: readonly { readonly id: string; readonly host: string; readonly usd: number }[];
}

/** The policy, or null when missing / malformed. */
export function readResBudget(path = RES_BUDGET_PATH, stateRoot?: string): ResBudget | null {
  try {
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
    const cap = Number(resolveVmCap(doc?.monthly_cap_krw, stateRoot)); const fx = Number(doc?.usd_krw);
    return Number.isFinite(cap) && cap > 0 && Number.isFinite(fx) && fx > 0 ? { monthlyCapKrw: cap, usdKrw: fx } : null;
  } catch { return null; }
}

/** Pure: rate × the hours each lease ran inside the month of `now` (ended = stoppedAt, else endsAt when not live, else now). */
export function monthSpend(leases: readonly Lease[], now: Date, budget: ResBudget | null): MonthSpend {
  const month = now.toISOString().slice(0, 7);
  const m0 = Date.parse(`${month}-01T00:00:00.000Z`);
  const rows: { id: string; host: string; usd: number }[] = [];
  for (const l of leases) {
    if (!l.startedAt || l.ratePerHourUsd == null || l.ratePerHourUsd <= 0) continue;
    const live = l.state === 'active' || l.state === 'draining';
    const endIso = l.stoppedAt ?? (live ? null : l.endsAt ?? null);
    const end = Math.min(endIso ? Date.parse(endIso) : now.getTime(), now.getTime());
    const start = Math.max(Date.parse(l.startedAt), m0);
    if (!(end > start)) continue;
    rows.push({ id: l.id, host: l.host, usd: ((end - start) / 3_600_000) * l.ratePerHourUsd });
  }
  const estUsd = Math.round(rows.reduce((a, r) => a + r.usd, 0) * 100) / 100;
  return { month, estUsd, estKrw: budget ? Math.round(estUsd * budget.usdKrw) : 0, capKrw: budget?.monthlyCapKrw ?? null, usdKrw: budget?.usdKrw ?? null, leases: rows.length,
    source: 'lease-estimate', top: rows.sort((a, b) => b.usd - a.usd).slice(0, 3).map(r => ({ ...r, usd: Math.round(r.usd * 100) / 100 })) };
}

/** One line for the status sheet. Pure. */
export function spendLine(s: MonthSpend): string {
  const pct = s.capKrw ? ` (${Math.round((s.estKrw / s.capKrw) * 100)}%)` : '';
  return `${s.month} 추정 ₩${s.estKrw.toLocaleString('en-US')} / 상한 ${s.capKrw ? `₩${s.capKrw.toLocaleString('en-US')}` : '모름'}${pct} · $${s.estUsd} · 임대 ${s.leases}`
    + (s.top.length ? ` · 큰 것 ${s.top.map(t => `${t.host} $${t.usd}`).join(', ')}` : '');
}
