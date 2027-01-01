// Release-order outcomes are observations, not a causal comparison. The train service calls this after the one-hour window.
import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

interface Promotion { at: string; rev: number; pr: number; by: string; why: string; release: string }
type View = (pr: number) => Promise<{ ok: boolean; stdout: Buffer }>;
const retryCursor = new Map<string, number>();

interface Seen { ino: number; end: number; /** The last bytes read: another content there is another ledger. */ mark: Buffer; promotions: Promotion[]; done: Set<string>; unknown: Set<string> }
const seenLedgers = new Map<string, Seen>();
const MARK_BYTES = 256; // not-policy: enough to hold the time of the last row

function bytesAt(fd: number, from: number, to: number): Buffer {
  const out = Buffer.alloc(to - from);
  for (let at = 0; at < out.length;) {
    const n = readSync(fd, out, at, out.length - at, from + at);
    if (!n) throw new Error('Incomplete train ledger; urgent outcomes not measured');
    at += n;
  }
  return out;
}

/** OUTCOMES-READ-WHAT-IS-NEW (12-29: 414,000 rows, 128 MB, read and parsed whole on every look of the serving worker: 1 to 1.5 s alone and up to 600 MB).
 *  What was read stays read; only appended rows are parsed. A shorter, replaced or rewritten ledger is read from its start, and a torn or malformed
 *  row refuses every look, as before. */
function readOutcomes(ledger: string): Seen | null {
  let fd: number;
  try { fd = openSync(ledger, 'r'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  try {
    const { ino, size } = fstatSync(fd);
    const last = seenLedgers.get(ledger);
    const goesOn = !!last && last.ino === ino && last.end <= size && bytesAt(fd, last.end - last.mark.length, last.end).equals(last.mark);
    const seen: Seen = goesOn ? last : { ino, end: 0, mark: Buffer.alloc(0), promotions: [], done: new Set(), unknown: new Set() };
    const added = bytesAt(fd, seen.end, size);
    if (!added.length) return seen;
    if (added.at(-1) !== 0x0a) throw new Error('Incomplete train ledger; urgent outcomes not measured');
    const rows: Record<string, unknown>[] = [];
    for (const line of added.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line); } catch { throw new Error('Malformed train ledger; urgent outcomes not measured'); }
      if (row.event === 'train.must-land-set' || row.event === 'train.urgent-outcome') rows.push(row);
    }
    // Every added row could be read. Only now is it counted.
    for (const row of rows) count(seen, row);
    seen.mark = Buffer.concat([seen.mark, added.subarray(-MARK_BYTES)]).subarray(-MARK_BYTES);
    seen.end = size;
    seenLedgers.set(ledger, seen);
    return seen;
  } finally { closeSync(fd); }
}

function count({ promotions, done, unknown }: Seen, row: Record<string, unknown>): void {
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

/** Process at most one due PR per tick. Lock across read, observation and append, so restarts and competing workers do not duplicate outcomes. */
export async function urgentOutcomePass(ledger: string, now: number, view: View): Promise<void> {
  const unlock = tryAdvisoryFileLock(`${ledger}.urgent-outcome.lock`);
  if (!unlock) return;
  try {
    if (!Number.isFinite(now)) throw new Error('Invalid urgent outcome clock');
    const seen = readOutcomes(ledger);
    if (!seen) return;
    const { promotions, done, unknown } = seen;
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
