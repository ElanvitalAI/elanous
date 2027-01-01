import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withEnded } from '../kit/fleet-conductor/ended-batches.js';
import type { SpotWorker } from './spot-workers.js';

export interface ValueOffer { id: string; provider: string; region: string; zone: string; type: string }
export interface Quote { usd: number | null; observedAt?: string; placement?: number | null; evictionRate?: number | null }
export interface OfferValue extends ValueOffer, Quote {
  status: 'known' | 'unknown'; evictionsPerDay: number | null; coldStartP50Min: number | null;
  lostHours: number | null; usefulHourUsd: number | null;
}
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
type Observation = Pick<SpotWorker, 'zone' | 'type' | 'launchedAt' | 'onboardedAt' | 'endedAt' | 'notice' | 'lostWorkHours'> & { provider: string; market: string; reclaims?: number };
export function valueOffer(o: ValueOffer, q: Quote, workers: Observation[], now: Date, windowH: number): OfferValue {
  const rows = workers.filter(w => w.market === 'spot' && w.provider === o.provider && w.zone === o.zone && w.type === o.type
    && !w.notice?.source.startsWith('sim') && Date.parse(w.launchedAt) >= +now - windowH * 3600000);
  const hours = rows.map(w => (Math.min(+now, Date.parse(w.endedAt ?? now.toISOString())) - Date.parse(w.launchedAt)) / 3600000);
  const cold = rows.map(w => (Date.parse(w.onboardedAt ?? '') - Date.parse(w.launchedAt)) / 3600000);
  const evicted = rows.filter(w => w.notice?.reason === 'spot-preempt' || w.reclaims);
  const lost = evicted.map(w => w.lostWorkHours);
  const exposure = rows.length > 0 && hours.every(h => finite(h) && h > 0);
  const measured = exposure && cold.every(finite) && lost.every(finite);
  const total = hours.reduce((a, b) => a + b, 0);
  const loss = measured ? (lost as number[]).reduce((a, b) => a + b, 0) : null;
  const useful = measured ? total - cold.reduce((a, b) => a + b, 0) - loss! : 0;
  // Renewal estimate: billed lifetime / useful lifetime incorporates cold starts and our own lost work.
  const usd = finite(q.usd) && q.usd > 0 ? q.usd : null;
  const sorted = [...cold].sort((a, b) => a - b);
  return { ...o, ...q, usd, status: measured && useful > 0 && usd !== null ? 'known' : 'unknown',
    evictionsPerDay: exposure ? evicted.reduce((n, w) => n + (w.reclaims ?? 1), 0) * 24 / total : null,
    coldStartP50Min: rows.length && cold.every(finite) ? (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) * 30 : null,
    lostHours: loss, usefulHourUsd: measured && useful > 0 && usd !== null ? usd * total / useful : null };
}
export const valueOrder = (a?: OfferValue, b?: OfferValue): number =>
  Number(a?.usefulHourUsd == null) - Number(b?.usefulHourUsd == null)
  || (a?.usefulHourUsd ?? 0) - (b?.usefulHourUsd ?? 0);
export const valueTable = (rows: OfferValue[]): string => ['Provider / type / zone | $/h | evictions/day | cold-start p50 min | lost h | useful-hour $ | status | observed at',
  ...[...rows].sort(valueOrder).map(r => `${r.provider} / ${r.type} / ${r.zone} | ${[r.usd, r.evictionsPerDay, r.coldStartP50Min, r.lostHours, r.usefulHourUsd].map(v => v === null ? 'unknown' : v.toFixed(4)).join(' | ')} | ${r.status} | ${r.observedAt ?? 'unknown'}`)].join('\n');

/** At the reclaim edge, retain elapsed worker time since the last durable checkpoint. Missing ledger is unknown, never zero. */
export function lostWorkHours(dir: string | undefined, host: string, at: string): number | undefined {
  if (!dir) return;
  try {
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    const checkpoints = JSON.parse(readFileSync(join(dir, 'checkpoints.json'), 'utf8'));
    if (!ledger.batches || !checkpoints.goals) return;
    let lost = 0; let observed = false;
    for (const b of Object.values(withEnded(dir, ledger.batches, { words: [JSON.stringify(host)] })) as Array<{ host: string; state: string; at: string; goals: string[] }>) {
      if (b.host !== host) continue;
      if (b.state !== 'placed') return; // harvested/requeued work needs its own completion receipt; never infer zero loss
      for (const id of b.goals) {
        observed = true;
        const cp = checkpoints.goals[id];
        const from = cp?.host === host ? Math.max(Date.parse(b.at), Date.parse(cp.at)) : Date.parse(b.at);
        const elapsed = (Date.parse(at) - from) / 3600000;
        if (!finite(elapsed)) return;
        lost = Math.max(lost, elapsed); // concurrent goals share one billed worker, not additive CPU hours
      }
    }
    return observed ? lost : undefined; // No fleet work row is not proof that another work lane lost zero time.
  } catch { return; }
}
