// Release-order outcomes are observations, not a causal comparison. The train service calls this after the one-hour window.
import { appendFileSync, readFileSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

interface Promotion { at: string; rev: number; pr: number; by: string; why: string; release: string }
type View = (pr: number) => Promise<{ ok: boolean; stdout: Buffer }>;
const retryCursor = new Map<string, number>();

/** Process at most one due PR per tick. Lock across read, observation and append, so restarts and competing workers do not duplicate outcomes. */
export async function urgentOutcomePass(ledger: string, now: number, view: View): Promise<void> {
  const unlock = tryAdvisoryFileLock(`${ledger}.urgent-outcome.lock`);
  if (!unlock) return;
  try {
    if (!Number.isFinite(now)) throw new Error('Invalid urgent outcome clock');
    let text: string;
    try { text = readFileSync(ledger, 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
    if (text && !text.endsWith('\n')) throw new Error('Incomplete train ledger; urgent outcomes not measured');
    const promotions: Promotion[] = [], done = new Set<string>(), unknown = new Set<string>();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line); } catch { throw new Error('Malformed train ledger; urgent outcomes not measured'); }
      if (row.event === 'train.must-land-set' && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) && Number.isSafeInteger(row.rev)
        && typeof row.by === 'string' && typeof row.why === 'string' && typeof row.release === 'string' && Array.isArray(row.prs)) {
        for (const pr of row.prs) if (Number.isSafeInteger(pr) && pr > 0) promotions.push({ at: row.at, rev: row.rev as number, pr, by: row.by, why: row.why, release: row.release });
      }
      if (row.event === 'train.urgent-outcome' && Number.isSafeInteger(row.rev) && Number.isSafeInteger(row.pr)) {
        const key = `${row.rev}:${row.pr}`;
        if (row.outcome === 'unknown') unknown.add(key);
        else if (row.outcome === 'landed' || row.outcome === 'not-landed') done.add(key);
      }
    }
    const due = promotions.filter(p => now >= Date.parse(p.at) + 3600_000 && !done.has(`${p.rev}:${p.pr}`));
    const fresh = due.find(p => !unknown.has(`${p.rev}:${p.pr}`));
    const retries = due.filter(p => unknown.has(`${p.rev}:${p.pr}`));
    const cursor = retryCursor.get(ledger) ?? 0;
    const p = fresh ?? retries[cursor % retries.length];
    if (!p) return;
    if (!fresh) retryCursor.set(ledger, cursor + 1);
    let outcome: 'landed' | 'not-landed' | 'unknown' = 'unknown';
    let mergedAt: string | null = null;
    try {
      const result = await view(p.pr);
      if (result.ok) {
        const row = JSON.parse(result.stdout.toString()) as { state?: unknown; merged_at?: unknown };
        if ((row.state === 'open' || row.state === 'closed') && row.merged_at === null) outcome = 'not-landed';
        else if (row.state === 'closed' && typeof row.merged_at === 'string') {
          const t = Date.parse(row.merged_at);
          if (Number.isFinite(t) && t >= Date.parse(p.at) && t <= now) {
            mergedAt = row.merged_at;
            outcome = t <= Date.parse(p.at) + 3600_000 ? 'landed' : 'not-landed';
          }
        }
      }
    } catch { /* unreadable or timed out is unknown, never not-landed */ }
    if (outcome === 'unknown' && unknown.has(`${p.rev}:${p.pr}`)) return;
    appendFileSync(ledger, `${JSON.stringify({ event: 'train.urgent-outcome', at: new Date(now).toISOString(), promotedAt: p.at, rev: p.rev, pr: p.pr, release: p.release, by: p.by, why: p.why, outcome, mergedAt })}\n`);
  } finally { unlock(); }
}
