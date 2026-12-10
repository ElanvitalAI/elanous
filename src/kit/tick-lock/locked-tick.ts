// The tick report records completion. SQLite's writer lock is held for the entire
// tick, so a busy tick is skipped and process exit releases the lock automatically.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
}

const HOLDER_FILE = 'tick-holder.json';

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

export async function runLockedTick<T extends { at: string; error?: string }>(
  home: string,
  tick: () => Promise<T>,
  now = () => new Date(),
  opts: LockedTickOptions = {},
): Promise<T | TickSkip> {
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, 'tick-lock.sqlite'));
  try {
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      const holder = readHolder(home, now().getTime());
      const stale = !!holder && (opts.staleSec ?? 0) > 0 && holder.ageSec > opts.staleSec!;
      debug.log('loop.tick-lock', stale ? 'tick-stale-holder' : 'tick-running', { home, ...(holder ? { holderPid: holder.pid, holderAgeSec: holder.ageSec } : {}), ...(stale ? { staleSec: opts.staleSec } : {}) });
      if (stale && opts.onStale) {
        try { opts.onStale(holder!); } catch (e) { debug.log('loop.tick-lock', 'stale-alert-failed', { home, error: e instanceof Error ? e.message : String(e) }); }
      }
      return { skipped: 'tick-running', ...(holder ? { holder } : {}), ...(stale ? { stale: true as const } : {}) };
    }

    // the holder record: a skipped run reads its age (the lock itself has no time) · overwritten by the next holder
    try { writeFileSync(join(home, HOLDER_FILE), JSON.stringify({ pid: process.pid, startedAt: now().toISOString() })); } catch { /* the age is observation */ }
    const report = { ...await tick(), at: now().toISOString() };
    const path = join(home, 'last-tick.json');
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(report));
    renameSync(tmp, path);
    return report;
  } finally {
    db.close();
  }
}
