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

/** The live reading, or null when it could not be measured. */
export async function observeIdleKpi(now: Date, read: ReadSnapshot = readIdleSnapshot): Promise<IdleLiveResult | null> {
  try { return await measureIdleKpi(now, read); } catch { return null; }
}

type ReadSnapshot = (now: Date) => Promise<IdleLiveInput | null>;
/**
 * The same reading, which throws what stood in its way.
 * `only`: ask about these seats alone (current names, upper case). The work question costs seconds a seat; the answer for a seat is the same.
 * It is then asked of the holders of a cell too: `holdersWithWork` are those whom `eln work next` would send on, not those whose cell waits for somebody.
 */
export async function measureIdleKpi(now: Date, read: ReadSnapshot = readIdleSnapshot, only?: ReadonlySet<string>): Promise<IdleLiveResult & { holdersWithWork?: IdleLiveResult['stalledHolders'] }> {
  const all = await read(now);
  if (!all) throw new Error('no snapshot');
  const snapshot = only ? { ...all, isHand: (seat: string) => only.has(seat) && all.isHand(seat) } : all;
  const unmeasuredSeats: string[] = [];
  let measuredWorkSeats = 0, why = '';
  const hasWork = (seat: string): boolean => {
    let work: boolean | null;
    try { work = snapshot.hasWork(seat); } catch (error) { work = null; why ||= String(error); }
    if (work === null) { unmeasuredSeats.push(seat); return false; }
    measuredWorkSeats++;
    return work;
  };
  const seen = classifyIdleLive({ ...snapshot, hasWork });
  if (!seen) throw new Error('the snapshot could not be classified');
  const result = only ? { ...seen, holdersWithWork: seen.stalledHolders.filter(h => hasWork(h.seat)) } : seen;
  if (!unmeasuredSeats.length) return result;
  // With no positive observations the original fail-closed contract still applies.
  if (!measuredWorkSeats && !result.stalledHolders.length) throw new Error(`no answer to «has work» for ${unmeasuredSeats.sort().join(', ')}${why ? `: ${why}` : ''}`);
  return { ...result, unmeasuredSeats: unmeasuredSeats.sort() };
}

async function readIdleSnapshot(now: Date): Promise<IdleLiveInput> {
  const { federationPanesForPool } = await import('../els/federation-client.js');
  const rows = await federationPanesForPool();
  if (!rows) throw new Error('the pane list of the hosts did not answer');
  const panes: NonNullable<IdleLiveInput['panes']>[number][] = [];
  for (const row of rows) {
    const seat = paneSeatOf(row);
    if (!seat) continue;
    const status = row.status as { state?: unknown; since?: unknown } | undefined;
    if (!status || typeof status.state !== 'string' || typeof status.since !== 'number' || !Number.isFinite(status.since)) throw new Error(`the pane of ${seat} has no status`);
    panes.push({ seat, state: status.state, sinceMs: status.since });
  }
  const { releaseLedgerRoot, effectiveInstanceRoot } = await import('../instance/resolve.js');
  const root = releaseLedgerRoot();
  if (!existsSync(join(root, 'release', 'features.sqlite'))) throw new Error('no release ledger');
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
    if (!isLease(row)) throw new Error('a lease row is not readable');
    leases.push(row);
  }
  const isHand = liveHandPredicate();
  if (!isHand) throw new Error('the hand contract is not readable');
  const { liveWorkNextContext, liveWorkNext, liveWorkNextBoards } = await import('../kit/work-pull/board-walk-live.js');
  // As `eln work next` does before its walk. Without it the first to ask after a quiet minute got «panes unreadable», so no hand had an answer.
  const [{ primePanes }, { livePullPolicy }, { PANES_CACHE_DEFAULT }] = await Promise.all([import('../kit/work-pull/panes-cache.js'), import('../kit/work-pull/index.js'), import('../kit/work-pull/policy.js')]);
  await primePanes(livePullPolicy().policy.panesCache ?? PANES_CACHE_DEFAULT);
  const ctx = liveWorkNextContext(now.getTime());
  if (ctx.pull.error) throw new Error(`work-pull policy: ${ctx.pull.error}`);
  const answer = (seat: string, say: (why: string) => void) => idleHasWork(ctx, liveWorkNextBoards, liveWorkNext, say)(seat);
  return { panes, cells, leases, nowMs: now.getTime(), isHand, canon: liveSeatCanon(), leaseSilenceMin: writerLeaseSilenceMin(),
    hasWork: seat => { let why = ''; const work = answer(seat, w => { why = w; }); if (work === null) throw new Error(why || 'no answer'); return work; } };
}

// Use the same fail-closed work probe for every idle hand in this snapshot.
export function idleHasWork(ctx: WorkNextContext,
  boards: typeof import('../kit/work-pull/board-walk-live.js').liveWorkNextBoards,
  next: typeof import('../kit/work-pull/board-walk-live.js').liveWorkNext, say?: (why: string) => void): (seat: string) => boolean | null {
  return seat => {
    try {
      // These adapters otherwise turn unavailable sources into conservative empty/fallback
      // values. Force the reads and check their explicit failure signals before a no-work answer.
      const missing = !ctx.active() ? 'the panes' : !ctx.waitFacts() ? 'the open PRs' : !ctx.parkFacts() ? 'the PR heads' : '';
      if (missing) { say?.(`${missing} could not be read`); return null; }
      if (!ctx.crossVersionStatus || !ctx.crossVersionStatusFailed) { say?.('the other boards could not be read'); return null; }
      ctx.crossVersionStatus();
      if (ctx.crossVersionStatusFailed()) { say?.('the other boards could not be read'); return null; }
      for (const version of boards(seat, { ctx }).versions) if (!ctx.cells(version)) { say?.(`board ${version} could not be read`); return null; }
      const code = next(seat, { ctx, peek: true }).code;
      if (code !== 0 && code !== 3 && code !== 4) say?.(`work next answered ${code}`);
      return code === 0 || code === 4 ? true : code === 3 ? false : null;
    } catch (error) { say?.(String(error)); return null; }
  };
}
