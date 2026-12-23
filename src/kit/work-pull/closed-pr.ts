/**
 * LAND-REPAIR-CLOSED-PR-CLAIMABLE — is PR #N positively CLOSED without a merge?
 *
 * 12-19: 165 of 0.4.20's yellow LAND-REPAIR-N cells named PRs that had been closed (needs-rebuild sweeps) — `work next` only
 * skipped MERGED ones, so hands claimed closed-PR repair cells and sat on them as WIP. This reader answers «closed» only on a
 * positive answer:
 *   - a PR the open snapshot lists is never closed (and the open snapshot must be readable at all);
 *   - MERGED is terminal: cached on disk for good. CLOSED can be reopened: its cache row only lives `closedTtlMs`, and
 *     `confirm(pr)` re-reads it live (never the cache) before anything is written on its strength;
 *   - at most `budget` state reads and `totalMs` of read time per reader = per pull (each read clipped to what is left) —
 *     past either, or on any read error, the answer is «not closed», the pre-fix behaviour (never a wrong skip).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface ClosedPrReaderDeps {
  readonly cachePath: string;
  /** true when the open-PR snapshot lists `pr`. */
  readonly isOpen: (pr: number) => boolean;
  /** false when the open-PR snapshot could not be read — then nothing is closed. */
  readonly openKnown: () => boolean;
  /** The PR's state as GitHub names it (OPEN · CLOSED · MERGED) within `timeoutMs` · null/throw = unknown. */
  readonly stateOf: (pr: number, timeoutMs: number) => string | null;
  /** State reads allowed per reader (one pull). */
  readonly budget: number;
  /** Wall time for all state reads of the reader's lifetime — create one reader per pull and share it across the boards. */
  readonly totalMs: number;
  /** Longest single read. */
  readonly perReadMs: number;
  /** How long a CLOSED answer is trusted from the cache. */
  readonly closedTtlMs: number;
  readonly now: () => number;
}

interface Row { readonly state: 'CLOSED' | 'MERGED'; readonly at: number }

function readCache(path: string): Record<string, Row> {
  try {
    if (!existsSync(path)) return {};
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, Row> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as Partial<Row> | null;
      if (r && (r.state === 'CLOSED' || r.state === 'MERGED') && typeof r.at === 'number') out[k] = { state: r.state, at: r.at };
    }
    return out;
  } catch { return {}; }
}

function writeCache(path: string, cache: Record<string, Row>): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache));
    renameSync(tmp, path);
  } catch { /* a lost cache write only costs a re-read */ }
}

export interface ClosedPrReader {
  /** Closed per cache (MERGED forever · CLOSED within its TTL) or one budgeted live read. */
  (pr: number): boolean;
  /** Closed per a live read now (the cache is not consulted) — gate for writes. */
  readonly confirm: (pr: number) => boolean;
  /** Positively MERGED: per cache (forever) or one budgeted live read, shared with the closed check · unknown = false. */
  readonly merged: (pr: number) => boolean;
  /** What is known without a read (open snapshot · this pull's answers · the cache) · unknown = only GitHub can tell. */
  readonly known: (pr: number) => 'merged' | 'closed' | 'neither' | 'unknown';
}

export function closedPrReader(d: ClosedPrReaderDeps): ClosedPrReader {
  let cache: Record<string, Row> | undefined;
  let left = d.budget;
  let spent = 0;
  const memo = new Map<number, boolean>();
  const confirmed = new Map<number, boolean>();
  const live = (pr: number): 'CLOSED' | 'MERGED' | 'OPEN' | null => {
    const t0 = d.now();
    const remaining = d.totalMs - spent;
    if (left <= 0 || remaining <= 0) return null;
    left -= 1;
    let state: string | null = null;
    try { state = d.stateOf(pr, Math.min(d.perReadMs, remaining)); } catch { state = null; } finally { spent += Math.max(0, d.now() - t0); }
    const s = state?.toUpperCase();
    if (s === 'CLOSED' || s === 'MERGED') {
      cache ??= readCache(d.cachePath);
      cache[String(pr)] = { state: s, at: d.now() };
      writeCache(d.cachePath, cache);
      return s;
    }
    if (s === 'OPEN') {
      cache ??= readCache(d.cachePath);
      if (cache[String(pr)]) { delete cache[String(pr)]; writeCache(d.cachePath, cache); }
      return 'OPEN';
    }
    return null;
  };
  const gone = (pr: number): boolean => { try { return d.openKnown() && !d.isOpen(pr); } catch { return false; } };
  const mergedMemo = new Map<number, boolean>();
  const cached = (pr: number): Row['state'] | null => {
    cache ??= readCache(d.cachePath);
    const row = cache[String(pr)];
    return row?.state === 'MERGED' || (row?.state === 'CLOSED' && d.now() - row.at < d.closedTtlMs) ? row.state : null;
  };
  const look = (pr: number): void => {
    let state: string | null = null;
    try { if (gone(pr)) state = cached(pr) ?? live(pr); } catch { state = null; }
    memo.set(pr, state === 'CLOSED');
    mergedMemo.set(pr, state === 'MERGED');
  };
  const read = ((pr: number): boolean => { if (!memo.has(pr)) look(pr); return memo.get(pr)!; }) as ClosedPrReader;
  const doors = read as { confirm: ClosedPrReader['confirm']; merged: ClosedPrReader['merged']; known: ClosedPrReader['known'] };
  doors.known = (pr) => {
    if (memo.has(pr)) return memo.get(pr) ? 'closed' : mergedMemo.get(pr) ? 'merged' : 'neither';
    if (!gone(pr)) return 'neither';
    const state = cached(pr);
    return state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'unknown';
  };
  doors.merged = (pr) => { if (!mergedMemo.has(pr)) look(pr); return mergedMemo.get(pr)!; };
  doors.confirm = (pr) => {
    if (confirmed.has(pr)) return confirmed.get(pr)!; // one live read per PR per pull
    let ok = false;
    try { ok = gone(pr) && live(pr) === 'CLOSED'; } catch { ok = false; }
    confirmed.set(pr, ok);
    memo.set(pr, ok);
    return ok;
  };
  return read;
}
