import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface RemovedFolderCommitEntry {
  readonly at: string;
  readonly folder: string;
  readonly commit: string;
  readonly where: string;
  readonly by: string;
  readonly status: 'pending' | 'removed' | 'remove-failed';
  readonly error?: string;
}

export const removedFoldersLedgerPath = (stateRoot: string): string =>
  join(stateRoot, 'res', 'reaper', 'removed-folders.jsonl');

const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;
/** A folder whose commit nobody can read any more (its git pointer is broken, or it never held a checkout) is written too, with the copy that was kept of it. */
export const COMMIT_UNKNOWN = 'unknown', KEPT_COPY = 'copy:';
const named = (commit: string, where: string): boolean => COMMIT_RE.test(commit) || (commit === COMMIT_UNKNOWN && where.startsWith(KEPT_COPY) && where.length > KEPT_COPY.length);
const LOCK_STALE_MS = 30_000;   // not-policy: lockfile stale-pid recovery bound
const LOCK_WAIT_MS = 2_000;     // not-policy: lockfile contention wait bound
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

const sleepMs = (ms: number): void => {
  Atomics.wait(SLEEP_BUF, 0, 0, ms); // the caller removes folders one after another, so it may stand still for the lock
};

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

function withLedgerLock<T>(ledgerPath: string, fn: () => T): T {
  const lockPath = `${ledgerPath}.lock`;
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number; at?: string };
        const age = Date.now() - Date.parse(String(raw.at ?? ''));
        if (typeof raw.pid !== 'number' || !pidAlive(raw.pid) || !Number.isFinite(age) || age >= LOCK_STALE_MS) {
          stale = true;
        }
      } catch {
        stale = true;
      }
      if (stale) {
        rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('commit-ledger-lock-timeout');
      }
      sleepMs(10); // another cleaner writes its line; it holds the lock for milliseconds
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export function readRemovedFoldersLedger(ledgerPath: string): RemovedFolderCommitEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8');
  const out: RemovedFolderCommitEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed) as Partial<RemovedFolderCommitEntry>;
    if (
      typeof parsed.folder !== 'string' || !parsed.folder
      || typeof parsed.commit !== 'string' || typeof parsed.where !== 'string' || !parsed.where.trim() || !named(parsed.commit, parsed.where)
      || typeof parsed.by !== 'string' || !parsed.by
      || typeof parsed.at !== 'string'
      || (parsed.status !== 'pending' && parsed.status !== 'removed' && parsed.status !== 'remove-failed')
    ) {
      throw new Error('commit-ledger-corrupt');
    }
    out.push(parsed as RemovedFolderCommitEntry);
  }
  return out;
}

function writeLedgerAtomic(ledgerPath: string, entries: readonly RemovedFolderCommitEntry[]): void {
  const tmp = `${ledgerPath}.tmp.${process.pid}.${Date.now()}`;
  const content = entries.map(e => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, content, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, ledgerPath);
}

/**
 * Record `{ folder, commit, where }` as a single JSONL line BEFORE deleting a completed-task folder.
 * Deduplicates by `(folder, commit)` so a retried folder never produces two lines.
 * Fail-closed: returns `{ ok: false, why }` if commit/where is invalid or the ledger cannot be read/written.
 */
export function recordFolderCommitBeforeRemove(
  ledgerPath: string,
  entry: { readonly folder: string; readonly commit: string; readonly where: string; readonly by: string; readonly at: string },
): { readonly ok: true } | { readonly ok: false; readonly why: string } {
  const folder = entry.folder.trim();
  const commit = entry.commit.trim().toLowerCase();
  const where = entry.where.trim();
  if (!folder) return { ok: false, why: 'folder-unknown' };
  if (!named(commit, where)) return { ok: false, why: 'commit-unknown' };
  if (!where) return { ok: false, why: 'where-unknown' };
  try {
    return withLedgerLock(ledgerPath, () => {
      const entries = readRemovedFoldersLedger(ledgerPath);
      const idx = entries.findIndex(e => e.folder === folder && e.commit.toLowerCase() === commit);
      const next: RemovedFolderCommitEntry = {
        at: entry.at,
        folder,
        commit,
        where,
        by: entry.by,
        status: 'pending',
      };
      if (idx >= 0) {
        entries[idx] = next;
        writeLedgerAtomic(ledgerPath, entries);
      } else {
        const fd = openSync(ledgerPath, 'a', 0o600);
        try {
          writeSync(fd, `${JSON.stringify(next)}\n`, undefined, 'utf8');
        } finally {
          closeSync(fd);
        }
      }
      return { ok: true } as const;
    });
  } catch {
    return { ok: false, why: 'commit-ledger-unwritable' };
  }
}

/** Say in the same line how the removal ended. */
export function markFolderCommitOutcome(
  ledgerPath: string,
  outcome: { readonly folder: string; readonly commit: string; readonly ok: boolean; readonly error?: string },
): void {
  const folder = outcome.folder.trim();
  const commit = outcome.commit.trim().toLowerCase();
  try {
    withLedgerLock(ledgerPath, () => {
      const entries = readRemovedFoldersLedger(ledgerPath);
      const idx = entries.findIndex(e => e.folder === folder && e.commit.toLowerCase() === commit);
      if (idx < 0) return;
      const cur = entries[idx]!;
      entries[idx] = {
        at: cur.at,
        folder: cur.folder,
        commit: cur.commit,
        where: cur.where,
        by: cur.by,
        status: outcome.ok ? 'removed' : 'remove-failed',
        ...(!outcome.ok ? { error: outcome.error || 'remove-failed' } : {}),
      };
      writeLedgerAtomic(ledgerPath, entries);
    });
  } catch {
    // Recording before removal already succeeded; outcome update is best-effort.
  }
}
