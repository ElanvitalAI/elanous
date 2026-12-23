// The tick report records completion. SQLite's writer lock is held for the entire
// tick, so a busy tick is skipped and process exit releases the lock automatically.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';

/** The tick that holds the lock: who (pid) and since when — written next to the lock when it is taken. */
export interface TickHolder { pid: number; startedAt: string; ageSec: number }
/**
 * A skipped tick. TRAIN-MANAGER-RETRY-WAIT-STALL-1209 (12-09 22:40 KST · train-manager last-tick 12:59Z, 40 min): a tick that
 * outlived its run timeout held the lock, and every trigger run in between skipped in 0.05 s and reported `ok` — the registry saw
 * success, nobody was told. The skip now names the holder and its age; `stale` = the holder is older than the caller's bound.
 */
export interface TickSkip { skipped: 'tick-running'; holder?: TickHolder; stale?: true }
export interface LockedTickOptions {
  /** A holder older than this (seconds) is stale — the caller's run timeout. Absent / ≤ 0 = never stale (old behaviour). */
  staleSec?: number;
  /** Called once per skipped run whose holder is stale (best-effort: a throw is logged, the skip still returns). */
  onStale?: (holder: TickHolder) => void;
  /** One pending wake may wait for the tick, until this absolute deadline. */
  wait?: { deadlineMs: number; sleep?: (ms: number) => Promise<void> };
}

const HOLDER_FILE = 'tick-holder.json';

const waitEnd = new AsyncLocalStorage<number | null>();
/** Inside a locked tick: when this run got the lock after waiting for it · null = it did not wait. Its wall clocks count from here. */
export const tickWaitEndedMs = (): number | null => waitEnd.getStore() ?? null;

// the file's identity ⊕ its bytes: an atomic rewrite (tmp + rename) is a new inode, an in-place rewrite changes the bytes — neither
// depends on the clock or the filesystem's mtime resolution (review #46355). Byte-identical rewrite = the same report either way.
const stampOf = (path: string): string | null => {
  try { const s = statSync(path); return `${s.ino}:${s.mtimeMs}:${s.size}:${createHash('sha1').update(readFileSync(path)).digest('hex')}`; } catch { return null; }
};
const readReport = (path: string): Record<string, unknown> | null => {
  try { const j = JSON.parse(readFileSync(path, 'utf8')) as unknown; return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null; } catch { return null; }
};

function readHolder(home: string, nowMs: number): TickHolder | undefined {
  try {
    const path = join(home, HOLDER_FILE);
    if (!existsSync(path)) return undefined;
    const h = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown; startedAt?: unknown };
    const at = typeof h.startedAt === 'string' ? Date.parse(h.startedAt) : NaN;
    if (typeof h.pid !== 'number' || !Number.isFinite(at)) return undefined;
    return { pid: h.pid, startedAt: h.startedAt as string, ageSec: Math.max(0, Math.round((nowMs - at) / 1000)) };
  } catch { return undefined; }
}

/** A holder file survives release; only SQLITE_BUSY proves that it still owns the tick lock. */
export function readHeldTick(home: string, nowMs: number): TickHolder | undefined {
  if (!existsSync(join(home, 'tick-lock.sqlite'))) return undefined;
  let db: Database | undefined;
  try {
    db = new Database(join(home, 'tick-lock.sqlite'), { create: false, readwrite: true });
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    return undefined;
  } catch (e) { return (e as { code?: string }).code === 'SQLITE_BUSY' ? readHolder(home, nowMs) : undefined; }
  finally { db?.close(); }
}

export async function runLockedTick<T extends { at: string; error?: string }>(
  home: string,
  tick: () => Promise<T>,
  now = () => new Date(),
  opts: LockedTickOptions = {},
): Promise<T | TickSkip> {
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, 'tick-lock.sqlite'));
  let waiter: Database | undefined;
  try {
    while (true) {
    try { db.exec('BEGIN IMMEDIATE'); break; } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      const holder = readHolder(home, now().getTime());
      const stale = !!holder && (opts.staleSec ?? 0) > 0 && holder.ageSec > opts.staleSec!;
      if (!waiter || stale) debug.log('loop.tick-lock', stale ? 'tick-stale-holder' : 'tick-running', { home, ...(holder ? { holderPid: holder.pid, holderAgeSec: holder.ageSec } : {}), ...(stale ? { staleSec: opts.staleSec } : {}) });
      if (stale && opts.onStale) {
        try { opts.onStale(holder!); } catch (e) { debug.log('loop.tick-lock', 'stale-alert-failed', { home, error: e instanceof Error ? e.message : String(e) }); }
      }
      if (!stale && opts.wait && now().getTime() < opts.wait.deadlineMs) {
        if (!waiter) {
          waiter = new Database(join(home, 'tick-waiter.sqlite'));
          try { waiter.exec('BEGIN IMMEDIATE'); }
          catch (e) { if ((e as { code?: string }).code !== 'SQLITE_BUSY') throw e; waiter.close(); waiter = undefined; return { skipped: 'tick-running', ...(holder ? { holder } : {}) }; }
        }
        await (opts.wait.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(Math.min(1000, opts.wait.deadlineMs - now().getTime()));
        if (now().getTime() < opts.wait.deadlineMs) continue;
        const lastHolder = readHolder(home, now().getTime());
        const lastStale = !!lastHolder && (opts.staleSec ?? 0) > 0 && lastHolder.ageSec > opts.staleSec!;
        if (lastStale) debug.log('loop.tick-lock', 'tick-stale-holder', { home, holderPid: lastHolder!.pid, holderAgeSec: lastHolder!.ageSec, staleSec: opts.staleSec });
        if (lastStale && opts.onStale) {
          try { opts.onStale(lastHolder!); } catch (e) { debug.log('loop.tick-lock', 'stale-alert-failed', { home, error: e instanceof Error ? e.message : String(e) }); }
        }
        return { skipped: 'tick-running', ...(lastHolder ? { holder: lastHolder } : {}), ...(lastStale ? { stale: true as const } : {}) };
      }
      return { skipped: 'tick-running', ...(holder ? { holder } : {}), ...(stale ? { stale: true as const } : {}) };
    }
    }
    const waited = waiter ? now().getTime() : null;
    waiter?.close(); waiter = undefined;

    // the holder record: a skipped run reads its age (the lock itself has no time) · overwritten by the next holder
    try { writeFileSync(join(home, HOLDER_FILE), JSON.stringify({ pid: process.pid, startedAt: now().toISOString() })); } catch { /* the age is observation */ }
    const path = join(home, 'last-tick.json');
    const before = stampOf(path);
    const startedMs = Date.now();
    const returned = await waitEnd.run(waited, tick);
    // TICK-RECORD-NO-CLOBBER (12-14 · judge-butler · gate-desk · tc/mk/ux-super-agent last-tick.json = 33 bytes {"at"} → every KPI
    // «모름»): a body that writes its own report during the tick (the judge-butler.tick runner's kpi/queue/budget · the walk record)
    // was replaced by the wrapper's thin return value. A report rewritten during THIS tick (inode · mtime · size changed) is kept and the return value lands on
    // top; a file left from an earlier tick is still replaced (no stale keys carried forward).
    // this tick's report = the file changed (identity ⊕ bytes) or its own `at` falls inside this tick [start, now] — a future `at`
    // (skew) or an older one never counts by time alone. A body that re-saves the previous report byte for byte reported nothing new.
    const current = readReport(path);
    const ownAt = typeof current?.at === 'string' ? Date.parse(current.at) : NaN;
    const written = current && (stampOf(path) !== before || (ownAt >= startedMs && ownAt <= Date.now())) ? current : null;
    const report = { ...(written ?? {}), ...returned, at: now().toISOString() } as T;
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(report));
    renameSync(tmp, path);
    return report;
  } finally {
    waiter?.close();
    db.close();
  }
}
