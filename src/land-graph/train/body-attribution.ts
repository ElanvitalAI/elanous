// SUBAGENT-LANDING-PARITY: the normal train emits producer-tagged evidence; W91 owns share adjustment.
import type { Car } from './plan.js';

type Event = Record<string, unknown>;
export function withBodyAttribution(cars: readonly Car[], ledger: (row: Event) => void, now: () => number = Date.now): (row: Event) => void {
  const producers = new Map(cars.filter(c => c.workerBody).map(c => [c.pr, c]));
  return row => {
    const car = typeof row.pr === 'number' ? producers.get(row.pr) : undefined;
    ledger(car ? { ...row, body: car.workerBody } : row);
    if (!car) return;
    const failed = row.event === 'train.review-fail-at-merge' || row.event === 'train.review-blocked'
      || (row.event === 'train.review' && (row.verdict === 'FAIL'
        || (Array.isArray(row.securityFindings) && row.securityFindings.length > 0)));
    if (row.event === 'train.landed' || failed) ledger({
      event: 'train.body-outcome', at: now(), body: car.workerBody, pr: car.pr,
      head: typeof row.head === 'string' ? row.head : car.head,
      outcome: failed ? 'review-failed' : 'landed',
    });
  };
}

/** Fold the complete ledger before selecting [from,to): retries cannot inflate later windows.
 * A head with both a failure and a subsequent waived landing is one failed attempt, not two samples.
 * Missing producer/time/head is unmeasured. Conflicting producer labels are excluded. */
export function foldLandingBodyOutcomes(rows: readonly Event[], from: number, to: number): Record<string, { successes: number; failures: number }> {
  const heads = new Map<string, { body: string; at: number; failed: boolean; conflict: boolean }>();
  for (const r of rows) {
    if (r.event !== 'train.body-outcome' || typeof r.body !== 'string' || !r.body
      || typeof r.pr !== 'number' || !Number.isSafeInteger(r.pr) || r.pr <= 0
      || typeof r.head !== 'string' || !r.head || !['landed', 'review-failed'].includes(String(r.outcome))) continue;
    const at = typeof r.at === 'number' ? r.at : typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    if (!Number.isFinite(at) || at >= to) continue;
    const key = `${r.pr}:${r.head}`;
    const old = heads.get(key);
    if (old) {
      old.conflict ||= old.body !== r.body;
      old.failed ||= r.outcome === 'review-failed';
      old.at = Math.min(old.at, at);
    } else heads.set(key, { body: r.body, at, failed: r.outcome === 'review-failed', conflict: false });
  }
  const counts: Record<string, { successes: number; failures: number }> = Object.create(null);
  for (const h of heads.values()) {
    if (h.conflict || h.at < from) continue;
    const c = counts[h.body] ??= { successes: 0, failures: 0 };
    if (h.failed) c.failures++; else c.successes++;
  }
  return counts;
}
