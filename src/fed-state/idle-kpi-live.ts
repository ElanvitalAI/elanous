// Strict live observation for the CLI: never feed fail-soft hand-pool defaults to the classifier.
import { existsSync, readFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { classifyIdleLive, type IdleLiveInput, type IdleLiveResult } from './idle-live.js';
import { paneSeatOf } from '../seat/hand-pool-live.js';
import { liveHandPredicate, liveSeatCanon } from './kpi.js';
import type { WorkNextContext } from '../kit/work-pull/board-walk-live.js';

// Read the ownership projection, not every board's complete event/evidence history. The
// latest claim/status resets a writer; only yellow assignments expose a writer.
export function readIdleCells(db: Database): NonNullable<IdleLiveInput['cells']> {
  const rows = db.query(`SELECT a.owner, a.status,
    (SELECT e."to" FROM events e WHERE e.version = a.version AND e.feature_id = a.feature_id
      AND e.field IN ('writer', 'claim', 'status') ORDER BY e.seq DESC LIMIT 1) AS boundary,
    (SELECT e.field FROM events e WHERE e.version = a.version AND e.feature_id = a.feature_id
      AND e.field IN ('writer', 'claim', 'status') ORDER BY e.seq DESC LIMIT 1) AS field
    FROM assignments a ORDER BY a.rowid`).all() as Array<{owner: string | null; status: string; boundary: string | null; field: string | null}>;
  return rows.map(row => {
    const value = row.status === 'yellow' && row.field === 'writer' && row.boundary !== null ? JSON.parse(row.boundary) : null;
    return { owner: row.owner, status: row.status, writer: value && typeof value.seat === 'string' ? value.seat : undefined };
  });
}

export async function observeIdleKpi(now: Date, read = readIdleSnapshot): Promise<IdleLiveResult | null> {
  try {
    const snapshot = await read(now);
    if (!snapshot) return null;
    const unmeasuredSeats: string[] = [];
    let measuredWorkSeats = 0;
    const result = classifyIdleLive({ ...snapshot, hasWork: seat => {
      let work: boolean | null;
      try { work = snapshot.hasWork(seat); } catch { work = null; }
      if (work === null) { unmeasuredSeats.push(seat); return false; }
      measuredWorkSeats++;
      return work;
    } });
    if (!result) return null;
    if (!unmeasuredSeats.length) return result;
    // With no positive observations the original fail-closed contract still applies.
    if (!measuredWorkSeats && !result.stalledHolders.length) return null;
    return { ...result, unmeasuredSeats: unmeasuredSeats.sort() };
  } catch { return null; }
}

async function readIdleSnapshot(now: Date): Promise<IdleLiveInput | null> {
  const { federationPanesForPool } = await import('../els/federation-client.js');
  const rows = await federationPanesForPool();
  if (!rows) return null;
  const panes: NonNullable<IdleLiveInput['panes']>[number][] = [];
  for (const row of rows) {
    const seat = paneSeatOf(row);
    if (!seat) continue;
    const status = row.status as { state?: unknown; since?: unknown } | undefined;
    if (!status || typeof status.state !== 'string' || typeof status.since !== 'number' || !Number.isFinite(status.since)) return null;
    panes.push({ seat, state: status.state, sinceMs: status.since });
  }
  const { releaseLedgerRoot, effectiveInstanceRoot } = await import('../instance/resolve.js');
  const root = releaseLedgerRoot();
  if (!existsSync(join(root, 'release', 'features.sqlite'))) return null;
  const db = new Database(join(root, 'release', 'features.sqlite'), { readonly: true });
  let cells: NonNullable<IdleLiveInput['cells']>;
  try { cells = readIdleCells(db); } finally { db.close(); }
  const { isLease, cellWriterLeasePath, writerLeaseSilenceMin } = await import('../nexus/cell-writer-lease.js');
  const leasePath = cellWriterLeasePath(effectiveInstanceRoot());
  // Validate and classify the same snapshot, even if another writer appends mid-probe.
  let history: string;
  try { history = readFileSync(leasePath, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; history = ''; }
  const leases = [];
  for (const line of history.split('\n')) {
    if (!line.trim()) continue;
    const row: unknown = JSON.parse(line);
    if (!isLease(row)) return null;
    leases.push(row);
  }
  const isHand = liveHandPredicate();
  if (!isHand) return null;
  const { liveWorkNextContext, liveWorkNext, liveWorkNextBoards } = await import('../kit/work-pull/board-walk-live.js');
  const ctx = liveWorkNextContext(now.getTime());
  if (ctx.pull.error) return null;
  return { panes, cells, leases, nowMs: now.getTime(), isHand, canon: liveSeatCanon(), leaseSilenceMin: writerLeaseSilenceMin(),
    hasWork: idleHasWork(ctx, liveWorkNextBoards, liveWorkNext) };
}

// Use the same fail-closed work probe for every idle hand in this snapshot.
export function idleHasWork(ctx: WorkNextContext,
  boards: typeof import('../kit/work-pull/board-walk-live.js').liveWorkNextBoards,
  next: typeof import('../kit/work-pull/board-walk-live.js').liveWorkNext): (seat: string) => boolean | null {
  return seat => {
    try {
      // These adapters otherwise turn unavailable sources into conservative empty/fallback
      // values. Force the reads and check their explicit failure signals before a no-work answer.
      if (!ctx.active() || !ctx.waitFacts() || !ctx.parkFacts()) return null;
      if (!ctx.crossVersionStatus || !ctx.crossVersionStatusFailed) return null;
      ctx.crossVersionStatus();
      if (ctx.crossVersionStatusFailed()) return null;
      for (const version of boards(seat, { ctx }).versions) if (!ctx.cells(version)) return null;
      const code = next(seat, { ctx, peek: true }).code;
      return code === 0 || code === 4 ? true : code === 3 ? false : null;
    } catch { return null; }
  };
}
