// kit/fleet-conductor/conductor-lock — the one way to take conductor.lock (graph runs, the minute pull, the inbox, an Elan's overflow).
// The file appears with its content in one step (link), so of two writers that find it absent exactly one gets it.
// Every step that looks at the holder and then removes or replaces the file runs under one more lock (`alone`), so no holder can leave
// and no other can come between the look and the step.
import { Database } from 'bun:sqlite';
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const conductorLockPath = (dir: string): string => join(dir, 'conductor.lock');
type Held = { run?: string; at?: string; turns?: true; pid?: number } | null;
const holder = (lock: string): Held => { try { return JSON.parse(readFileSync(lock, 'utf8')) as Held; } catch { return null; } };
const gone = (pid?: number): boolean => { if (!pid) return false; try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; } };
const tmpOf = (lock: string): string => `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;

export function tryCreateLock(lock: string, payload: string): boolean {
  const tmp = tmpOf(lock);
  writeFileSync(tmp, payload);
  try {
    linkSync(tmp, lock);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}

const STEP_WAIT_MS = 5_000; // not-policy: such a step is one file read and one rename
/** One of these steps at a time across processes. The system frees this lock when its process ends, so a crash leaves nothing behind. */
function alone<T>(lock: string, step: () => T): T {
  const db = new Database(`${lock}.step`);
  try {
    db.exec(`PRAGMA busy_timeout = ${STEP_WAIT_MS}`);
    db.exec('BEGIN IMMEDIATE');
    try { return step(); } finally { db.exec('ROLLBACK'); }
  } finally { db.close(); }
}

/** Drop the lock only when this run holds it. */
export function dropConductorLock(dir: string, runId: string): void {
  const lock = conductorLockPath(dir);
  if (holder(lock)?.run === runId) alone(lock, () => { if (holder(lock)?.run === runId) rmSync(lock, { force: true }); });
}

/** The holder says that its ledger nodes take turns (turn.ts). A run whose lock was taken over writes nothing. */
export function markConductorTurns(dir: string, runId: string): void {
  const lock = conductorLockPath(dir);
  if (holder(lock)?.run !== runId) return;
  alone(lock, () => {
    const current = holder(lock);
    if (current?.run !== runId) return;
    const tmp = tmpOf(lock);
    writeFileSync(tmp, `${JSON.stringify({ ...current, turns: true }, null, 1)}\n`);
    renameSync(tmp, lock);
  });
}

/** Is this graph run over? Its record lies under the graph that ran it, and more than the conductor's own graph takes the lock (12-26 02:52: a
 *  cut step of spot-checkpoint kept it, only fleet-conductor's records were read, and nothing was placed for 12 minutes). No record = not known. */
export function graphRunEnded(stateRoot: string, run: string): boolean {
  const root = join(stateRoot, 'graph-runs');
  let graphs: string[]; try { graphs = readdirSync(root); } catch { return false; }
  for (const graph of graphs) {
    let status: unknown;
    try { status = (JSON.parse(readFileSync(join(root, graph, `${run}.json`), 'utf8')) as { status?: string } | null)?.status; } catch { continue; }
    return status === 'done' || status === 'failed';
  }
  return false;
}

export interface TakeLock {
  readonly dir: string; readonly runId: string; readonly now: Date; readonly staleMin: number;
  /** the holder's graph run is over (its lock may be taken before it is stale) */
  readonly ended?: (run: string) => boolean;
  /** Holding is one process's own work, not a graph run of several: it is written down, and a holder that died is taken over at once
   *  (12-25 15:58: a killed `eln fail` kept every placement out for 31 minutes). A number that another process has since got waits for staleMin. */
  readonly pid?: number;
  readonly onTakeover?: (from: string, ageMin: number, ended: boolean) => void;
}
/** One holder at a time: the lock names its run; another run's lock younger than staleMin = busy, an older one is taken over by one taker. */
export function takeConductorLock(o: TakeLock): { ok: true } | { ok: false; holder: string; ageMin: number } {
  mkdirSync(o.dir, { recursive: true });
  const lock = conductorLockPath(o.dir);
  const payload = `${JSON.stringify({ run: o.runId, at: o.now.toISOString(), ...(o.pid ? { pid: o.pid } : {}) }, null, 1)}\n`;
  const ageOf = (at?: string): number => (at ? (o.now.getTime() - Date.parse(at)) / 60_000 : Infinity); // 출처: ms → minutes
  const busy = (h: Held) => ({ ok: false as const, holder: h?.run ?? 'unknown', ageMin: h?.at ? Math.round(ageOf(h.at)) : 0 });
  const replace = (): { ok: true } => { const tmp = tmpOf(lock); writeFileSync(tmp, payload); renameSync(tmp, lock); return { ok: true }; };
  if (tryCreateLock(lock, payload)) return { ok: true };
  const held = holder(lock);
  if (!held?.run) return tryCreateLock(lock, payload) ? { ok: true } : busy(holder(lock)); // released meanwhile, or unreadable
  let ended = false;
  if (held.run !== o.runId) {
    try { ended = gone(held.pid) || o.ended?.(held.run) === true; } catch { ended = false; }
    if (ageOf(held.at) < o.staleMin && !ended) return busy(held);
  }
  return alone(lock, () => {
    const current = holder(lock);
    if (!current?.run) return tryCreateLock(lock, payload) ? { ok: true } : busy(holder(lock));
    if (current.run !== held.run || current.at !== held.at) return busy(current);
    if (held.run !== o.runId) o.onTakeover?.(held.run, Math.round(ageOf(held.at)), ended);
    return replace();
  });
}
