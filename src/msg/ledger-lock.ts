// MSG-LEDGER-LOCK-CONTENTION (CEO 11-30 13:5x) — the seat-mail ledger's lock discipline in one place.
//
// Situation: messages.db (≈300 MB) ran in the rollback journal (journal_mode=delete) with ~40 live connections (seat TUIs ·
// loops · els · CLI). In that mode every reader's SHARED lock holds off a writer's commit and a committing writer's
// PENDING/EXCLUSIVE lock holds off every reader, so a busy minute pushed `msg post` · receipts · loop queue reads past the
// 5 s busy wait → «database is locked» (11-30 04Z: 827 log rows in one hour · COS lost its OP/COS queue from 04:23Z).
// Resolution: the ledger runs in WAL — readers never block the one writer and the writer never blocks readers; writers
// still queue behind each other on the busy wait (every write is BEGIN IMMEDIATE). A write that still meets a locked
// ledger before its body ran is retried with jittered backoff and the retry count is logged as one line.
import { Database, constants } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import { loadOpsPolicyPack } from '../definitions/ops-policy.js';

export interface LedgerLockPolicy {
  /** Busy wait for the one-time rollback-journal → WAL switch (it needs an exclusive lock for a moment; a busier ledger
   *  converts on a later open — the mode then lives in the file header, so old binaries switch with it). */
  readonly walSwitchBusyMs: number;
  /** Retries after the first locked attempt of one write. Each attempt already waited the full busy timeout, so a write
   *  still locked after these is a stuck writer, not contention — surfaced instead of hanging. */
  readonly writeRetries: number;
  /** Backoff base: retry n sleeps base·2^n plus up to the same again in jitter, so retrying writers spread out. */
  readonly retryBaseMs: number;
}

let policyCache: LedgerLockPolicy | null = null;
/** The values in force: policies/ops.yaml `msgLedgerLock` (read once per process) · an unreadable pack = the same values inline. */
export function ledgerLockPolicy(): LedgerLockPolicy {
  if (policyCache) return policyCache;
  let fromPack: LedgerLockPolicy | undefined;
  try { fromPack = loadOpsPolicyPack().msgLedgerLock; } catch { /* the pack is validated in its own tests; fall back */ }
  policyCache = fromPack ?? { walSwitchBusyMs: 2000, writeRetries: 2, retryBaseMs: 50 };
  return policyCache;
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms: number): void => { Atomics.wait(sleepCell, 0, 0, ms); };

/** SQLITE_BUSY / SQLITE_LOCKED as bun:sqlite reports them («database is locked» · «database table is locked»). */
export function isLedgerLocked(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && /^SQLITE_(BUSY|LOCKED)/.test(code)) return true;
  return /database (table )?is locked/i.test(error.message);
}

/**
 * Writable ledger open: keep the WAL side files after the last close (a read-only opener cannot create them, so a ledger
 * whose last writer deleted them would refuse every read-only open) and switch a rollback-journal ledger to WAL.
 * Never throws — a ledger that stays in the old mode still works, only slower under contention; the miss is logged.
 */
export function ensureLedgerWal(db: Database, busyTimeoutMs: number): void {
  try { db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1); } catch { /* older SQLite: side files may be removed on last close */ }
  let mode: string | undefined;
  try { mode = (db.query('PRAGMA journal_mode').get() as { journal_mode?: string } | null)?.journal_mode?.toLowerCase(); }
  catch { return; }
  if (mode === 'wal' || mode === 'memory') return;
  try {
    db.exec(`PRAGMA busy_timeout = ${ledgerLockPolicy().walSwitchBusyMs}`);
    const after = (db.query('PRAGMA journal_mode = WAL').get() as { journal_mode?: string } | null)?.journal_mode?.toLowerCase();
    try { debug.log('msg.ledger-lock', after === 'wal' ? 'wal-switched' : 'wal-switch-refused', { from: mode ?? null, to: after ?? null }, after === 'wal' ? {} : { level: 'warn' }); }
    catch { /* observability is fail-open */ }
  } catch (error) {
    try { debug.log('msg.ledger-lock', 'wal-switch-failed', { from: mode ?? null, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' }); }
    catch { /* observability is fail-open */ }
  } finally {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
  }
}

/**
 * Read-only ledger open. A WAL ledger whose side files are gone (its last writer closed without PERSIST_WAL — an old
 * binary or a raw connection) refuses a read-only open with «unable to open database file»: one writable touch recreates
 * them (no row is written), then the read-only open is retried once.
 */
export function openLedgerReadOnly(path: string, busyTimeoutMs: number): Database {
  const open = (): Database => {
    const db = new Database(path, { readonly: true });
    try {
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
      db.query('PRAGMA schema_version').get();
      return db;
    } catch (error) { db.close(); throw error; }
  };
  try { return open(); }
  catch (error) {
    if (!(error instanceof Error) || !/unable to open database file/i.test(error.message)) throw error;
    try {
      const touch = new Database(path);
      try { try { touch.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1); } catch { /* best effort */ } touch.query('PRAGMA schema_version').get(); }
      finally { touch.close(); }
    } catch { throw error; }
    return open();
  }
}

export interface LedgerLockRetryObservation { label: string; retries: number; outcome: 'ok' | 'gave-up' }

/** One log line per write that needed a retry — `eln logs --category msg.ledger-lock` counts them. */
function logRetry(observation: LedgerLockRetryObservation): void {
  try { debug.log('msg.ledger-lock', 'write-retry', { ...observation }, observation.outcome === 'ok' ? {} : { level: 'warn' }); }
  catch { /* observability is fail-open */ }
}

/**
 * Run `write` as one BEGIN IMMEDIATE transaction; when the ledger is locked BEFORE `write` ran (the BEGIN itself waited
 * out the busy timeout) retry with jittered backoff. A failure after `write` started is never retried: the transaction
 * rolled back but the body may have had effects outside SQLite, so the caller decides.
 */
export function immediateWithLockRetry<T>(db: Database, label: string, write: () => T,
  options: { retries?: number; baseMs?: number; random?: () => number; observe?: (o: LedgerLockRetryObservation) => void } = {}): T {
  const retries = options.retries ?? ledgerLockPolicy().writeRetries;
  const baseMs = options.baseMs ?? ledgerLockPolicy().retryBaseMs;
  const random = options.random ?? Math.random;
  const observe = options.observe ?? logRetry;
  for (let attempt = 0; ; attempt++) {
    let entered = false;
    try {
      const result = db.transaction(() => { entered = true; return write(); }).immediate();
      if (attempt > 0) observe({ label, retries: attempt, outcome: 'ok' });
      return result;
    } catch (error) {
      if (entered || !isLedgerLocked(error)) throw error;
      if (attempt >= retries) { observe({ label, retries: attempt, outcome: 'gave-up' }); throw error; }
      const step = baseMs * 2 ** attempt;
      sleepSync(step + Math.floor(random() * step));
    }
  }
}
