// Cross-process per-session lock (OP-LONG-SESSION-COMPACT-LOCK).
//
// Serializes JSONL appends, compactions, rotations, and deletes for a single
// session across processes.
//
// Invariants:
// - Fail-closed on timeout: no `proceedWhenBusy` fallback, never appends or
//   rewrites after the deadline expires.
// - Deadline-bounded retry: every wait sleeps via Atomics.wait (never spins
//   the CPU) and stops at `Date.now() + timeoutMs`.
// - Dead-holder cleanup without stealing from a live holder:
//   * Lock files are published atomically via temp-write + POSIX linkSync so
//     the lock path is never born empty (zero 0-byte initialization window).
//   * A live PID (kill(pid, 0) succeeds and not a Linux zombie / reused start
//     time) is NEVER broken on mtime age alone.
//   * Dead-holder reclamation is serialized per dead lock identity via a
//     dedicated reclaim guard file that re-verifies the dead lock before
//     unlinking, eliminating the two-reclaimer race where a slow contender
//     could delete a newly acquired live lock.

import { randomUUID } from 'node:crypto';
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type BigIntStats,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { debug } from '../debug/log.js';

// 출처: src/session/index.ts INDEX_LOCK_TIMEOUT_MS (10_000ms) — 세션 파일 잠금 기본 상한을 인덱스 잠금 상한과 맞춘다.
export const SESSION_LOCK_TIMEOUT_MS = 10_000; // not-policy: POSIX session file lock acquisition bound matching index lock
// 출처: src/session/index.ts withDirLock (10ms) — 잠금 경합 시 Atomics.wait 재시도 간격.
export const SESSION_LOCK_RETRY_MS = 10; // not-policy: low-level Atomics.wait poll interval for POSIX file lock
// 출처: src/session/index.ts RESIDENT_SESSION_LOCK_STALE_MS (30_000ms) — 손상·비정상 잠금 파일(유효 PID 부재)의 보수적 만료 기준.
export const SESSION_LOCK_UNINITIALIZED_STALE_MS = 30_000; // not-policy: fallback age for corrupt lock files without a parseable PID

export interface SessionLockOpts {
  /** Wall-clock deadline (ms) before failing closed with SessionLockTimeoutError. */
  timeoutMs?: number;
  /** Wait interval between bounded retries (ms). */
  retryMs?: number;
  /** Age threshold (ms) used ONLY when a lock file is empty/unparseable (no valid PID).
   *  A live holder PID is never broken on age alone. */
  uninitializedStaleMs?: number;
}

export interface SessionLockHandle {
  readonly lockPath: string;
  release(): void;
}

export class SessionLockTimeoutError extends Error {
  readonly lockPath: string;
  readonly timeoutMs: number;
  readonly holder: string | null;

  constructor(lockPath: string, timeoutMs: number, holder: string | null) {
    const holderSuffix = holder ? ` (holder: ${holder})` : '';
    super(`timed out after ${timeoutMs}ms acquiring session lock ${lockPath}${holderSuffix}`);
    this.name = 'SessionLockTimeoutError';
    this.lockPath = lockPath;
    this.timeoutMs = timeoutMs;
    this.holder = holder;
  }
}

interface ParsedOwner {
  pid: number;
  token: string | null;
  start: string | null;
  raw: string;
}

type HolderStatus =
  | { state: 'alive'; owner: ParsedOwner }
  | { state: 'dead'; owner: ParsedOwner }
  | { state: 'corrupt'; raw: string };

interface InProcessEntry {
  token: string;
  depth: number;
}

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
const heldLocks = new Map<string, InProcessEntry>();
/** Tokens this module published and is done with, whose file could not be removed. The file names our own live pid, so no
 *  dead-holder check ever frees it; only the token proves nobody holds it (a worker thread shares the pid, not the token).
 *  12-22: six seats answered nothing for 5-26 h behind such a file. */
const abandonedTokens = new Set<string>();
/** Dead locks whose refused removal is already in the log. */
const refusedReclaims = new Set<string>();
const scopedDefaultOpts: SessionLockOpts[] = [];

/** Scoped override for default session-lock timings (restored in finally; never adds a busy-proceed bypass). */
export function withSessionLockDefaults<T>(opts: SessionLockOpts, fn: () => T): T {
  scopedDefaultOpts.push(opts);
  try {
    return fn();
  } finally {
    scopedDefaultOpts.pop();
  }
}

function effectiveLockOpts(opts: SessionLockOpts): SessionLockOpts {
  const base = scopedDefaultOpts.at(-1);
  if (!base) return opts;
  return {
    timeoutMs: opts.timeoutMs ?? base.timeoutMs,
    retryMs: opts.retryMs ?? base.retryMs,
    uninitializedStaleMs: opts.uninitializedStaleMs ?? base.uninitializedStaleMs,
  };
}

export function sessionLockPath(id: string, root: string): string {
  return join(root, `${id}.jsonl.lock`);
}

function sleepMs(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(SLEEP_CELL, 0, 0, ms);
    return;
  } catch {
    const target = Date.now() + ms;
    while (Date.now() < target) { /* fallback wait */ }
  }
}

/** Linux `/proc/<pid>/stat` process start time (field 22) to detect PID reuse. Null on macOS. */
function processStart(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return null;
    // After ") ", field 3 is index 0, so field 22 (starttime) is index 19.
    return stat.slice(closeParen + 2).split(' ')[19] ?? null;
  } catch {
    return null;
  }
}

function isLinuxZombie(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) return false;
    return stat.slice(closeParen + 2).startsWith('Z ');
  } catch {
    return false;
  }
}

function parseOwner(rawText: string): ParsedOwner | null {
  const firstLine = rawText.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!firstLine) return null;
  const parts = firstLine.split(':');
  const pidPart = parts[0] ?? '';
  if (!/^[1-9]\d*$/.test(pidPart)) return null;
  const pid = Number.parseInt(pidPart, 10);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const token = parts[1]?.trim() ? parts[1]!.trim() : null;
  const start = parts[2]?.trim() ? parts[2]!.trim() : null;
  return { pid, token, start, raw: firstLine };
}

/** A lock that carries our own pid and is older than this program image: the image before us took it and was replaced in place
 *  (execve keeps the pid: the loop watchdog's restart, an update). Its memory is gone, so nobody can release it.
 *  12-23: 13 hands on one server saved nothing for up to 26 h behind such files, stalled on each write and were restarted again.
 *  A worker thread has a later birth than the main thread that shares its pid, so only the main thread may judge. */
function fromBeforeThisImage(lockPath: string, owner: ParsedOwner): boolean {
  if (!isMainThread || owner.pid !== process.pid) return false;
  try { return statSync(lockPath).mtimeMs < performance.timeOrigin; } catch { return false; }
}

function inspectHolder(lockPath: string): HolderStatus | null {
  let raw: string;
  try {
    raw = readFileSync(lockPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { state: 'corrupt', raw: '' };
  }
  const owner = parseOwner(raw);
  if (!owner) return { state: 'corrupt', raw: raw.trim() };

  try {
    process.kill(owner.pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return { state: 'dead', owner };
    // EPERM means the process exists under another UID -> alive.
    return { state: 'alive', owner };
  }

  if (fromBeforeThisImage(lockPath, owner)) return { state: 'dead', owner };
  if (isLinuxZombie(owner.pid)) return { state: 'dead', owner };
  if (owner.start !== null) {
    const currentStart = processStart(owner.pid);
    if (currentStart !== null && currentStart !== owner.start) {
      return { state: 'dead', owner };
    }
  }
  return { state: 'alive', owner };
}

function buildPayload(token: string): string {
  const start = processStart(process.pid);
  return start ? `${process.pid}:${token}:${start}\n` : `${process.pid}:${token}\n`;
}

/** Publish a lock file atomically with full PID:token payload already written.
 *  Returns true on success, false on EEXIST. */
function tryPublishExclusive(targetPath: string, token: string): boolean {
  const payload = buildPayload(token);
  const stagePath = `${targetPath}.${process.pid}.${token}.acq`;
  writeFileSync(stagePath, payload, { encoding: 'utf-8', mode: 0o600 });
  try {
    linkSync(stagePath, targetPath);
    return true; // nothing after the link may fail: the caller must always get the handle that frees it
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
      return tryOpenExclusiveFallback(targetPath, payload);
    }
    throw err;
  } finally {
    try { unlinkSync(stagePath); } catch { /* already gone */ }
  }
}

function tryOpenExclusiveFallback(targetPath: string, payload: string): boolean {
  let fd: number;
  try {
    fd = openSync(targetPath, 'wx', 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  try {
    writeSync(fd, payload);
    closeSync(fd);
    return true;
  } catch (err) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(targetPath); } catch { /* ignore */ }
    throw err;
  }
}

function releaseOwnedFile(targetPath: string, expectedToken: string): void {
  removeOwnedByToken(targetPath, expectedToken, 'release');
}

/** Remove `targetPath` only while it still carries `token`. A removal that fails is recorded, and the next acquire in this
 *  process finishes it. Returns true when the path is free of `token`. */
function removeOwnedByToken(targetPath: string, token: string, stage: 'release' | 'reclaim'): boolean {
  try {
    if (parseOwner(readFileSync(targetPath, 'utf-8'))?.token === token) unlinkSync(targetPath);
    abandonedTokens.delete(token);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') { abandonedTokens.delete(token); return true; }
    if (!abandonedTokens.has(token)) debug.log('session.lock', 'remove-failed', { path: targetPath, stage, code: code ?? String(err) }, { level: 'warn' });
    abandonedTokens.add(token);
    return false;
  }
}

/** Finish a removal that failed earlier in this process: a session lock or a reclaim guard. Returns true iff the path became free. */
function reclaimAbandoned(lockPath: string): boolean {
  if (abandonedTokens.size === 0) return false;
  let owner: ParsedOwner | null;
  try { owner = parseOwner(readFileSync(lockPath, 'utf-8')); } catch { return false; }
  if (!owner?.token || owner.pid !== process.pid || !abandonedTokens.has(owner.token)) return false;
  return removeOwnedByToken(lockPath, owner.token, 'reclaim');
}

function cleanupStaleReclaimGuard(reclaimPath: string, uninitializedStaleMs: number): void {
  try {
    const st = statSync(reclaimPath, { bigint: true });
    const status = inspectHolder(reclaimPath);
    if (!status) return;
    const reclaimable = status.state === 'dead'
      || (status.state === 'corrupt' && Date.now() - Number(st.mtimeMs) > uninitializedStaleMs);
    if (!reclaimable) return;
    const verify = statSync(reclaimPath, { bigint: true });
    if (verify.dev === st.dev && verify.ino === st.ino && verify.mtimeNs === st.mtimeNs) {
      unlinkSync(reclaimPath);
    }
  } catch { /* race — already gone */ }
}

/** Reclaim a provably dead (or expired corrupt) lock file without racing concurrent reclaimers.
 *  Returns true iff the stale lock was removed or observed gone. */
function tryReclaimDeadLock(lockPath: string, uninitializedStaleMs: number): boolean {
  let seenStat: BigIntStats;
  try {
    seenStat = statSync(lockPath, { bigint: true });
  } catch {
    return true; // lock already disappeared
  }

  const status = inspectHolder(lockPath);
  if (!status) return true;
  if (status.state === 'alive') return false;
  if (status.state === 'corrupt' && Date.now() - Number(seenStat.mtimeMs) <= uninitializedStaleMs) {
    return false;
  }

  const reclaimKey = status.state === 'dead' && status.owner.token
    ? `tok-${status.owner.token.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}`
    : `ino-${seenStat.ino}-${seenStat.mtimeNs}`;
  const reclaimPath = `${lockPath}.reclaim.${reclaimKey}`;
  const reclaimToken = randomUUID();

  // Our own guard whose removal failed earlier names a live pid too, so only its token can free it.
  const guarded = tryPublishExclusive(reclaimPath, reclaimToken)
    || (reclaimAbandoned(reclaimPath) && tryPublishExclusive(reclaimPath, reclaimToken));
  if (!guarded) {
    cleanupStaleReclaimGuard(reclaimPath, uninitializedStaleMs);
    return false;
  }

  try {
    let currentStat: BigIntStats;
    try {
      currentStat = statSync(lockPath, { bigint: true });
    } catch {
      return true;
    }
    const currentStatus = inspectHolder(lockPath);
    if (!currentStatus) return true;
    if (currentStatus.state === 'alive') return false;

    const sameLock = status.state === 'dead' && status.owner.token
      ? (currentStatus.state === 'dead'
        && currentStatus.owner.token === status.owner.token
        && currentStatus.owner.pid === status.owner.pid)
      : (currentStat.dev === seenStat.dev
        && currentStat.ino === seenStat.ino
        && currentStat.mtimeNs === seenStat.mtimeNs);

    if (!sameLock) return false;
    try {
      unlinkSync(lockPath);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return true;
      if (!refusedReclaims.has(reclaimPath)) debug.log('session.lock', 'remove-failed', { path: lockPath, stage: 'dead-holder', code: code ?? String(err) }, { level: 'warn' });
      refusedReclaims.add(reclaimPath); // once per dead lock: the acquire loop retries every few ms
      return false;
    }
  } finally {
    releaseOwnedFile(reclaimPath, reclaimToken);
  }
}

function describeHolder(lockPath: string): string | null {
  try {
    const first = readFileSync(lockPath, 'utf-8').split(/\r?\n/, 1)[0]?.trim() ?? '';
    return first || null;
  } catch {
    return null;
  }
}

/** Acquire an exclusive cross-process lock for session `id` under `root`.
 *  Re-entrant within the same process; fails closed with SessionLockTimeoutError
 *  when the deadline expires while held by a live holder. */
export function acquireSessionLock(
  id: string,
  root: string,
  opts: SessionLockOpts = {},
): SessionLockHandle {
  const lockPath = sessionLockPath(id, root);
  const key = resolve(lockPath);

  const existing = heldLocks.get(key);
  if (existing) {
    existing.depth += 1;
    let released = false;
    return {
      lockPath,
      release() {
        if (released) return;
        released = true;
        existing.depth -= 1;
        if (existing.depth <= 0) {
          heldLocks.delete(key);
          releaseOwnedFile(lockPath, existing.token);
        }
      },
    };
  }

  mkdirSync(dirname(lockPath), { recursive: true });
  const resolved = effectiveLockOpts(opts);
  const timeoutMs = Math.max(0, resolved.timeoutMs ?? SESSION_LOCK_TIMEOUT_MS);
  const retryMs = Math.max(1, resolved.retryMs ?? SESSION_LOCK_RETRY_MS);
  const uninitializedStaleMs = Math.max(0, resolved.uninitializedStaleMs ?? SESSION_LOCK_UNINITIALIZED_STALE_MS);
  const deadline = Date.now() + timeoutMs;
  // 출처: 데드락/무한 재시도 방지 — 즉시 연속 reclaim 상한 (이후 sleep + deadline 검사).
  const maxImmediateReclaims = 8;
  let consecutiveReclaims = 0;

  const myToken = randomUUID();
  for (;;) {
    const acquired = tryPublishExclusive(lockPath, myToken);
    if (acquired) {
      const entry: InProcessEntry = { token: myToken, depth: 1 };
      heldLocks.set(key, entry);
      let released = false;
      return {
        lockPath,
        release() {
          if (released) return;
          released = true;
          entry.depth -= 1;
          if (entry.depth <= 0) {
            heldLocks.delete(key);
            releaseOwnedFile(lockPath, entry.token);
          }
        },
      };
    }

    const reclaimed = reclaimAbandoned(lockPath) || tryReclaimDeadLock(lockPath, uninitializedStaleMs);
    if (reclaimed && consecutiveReclaims < maxImmediateReclaims && (Date.now() < deadline || consecutiveReclaims === 0)) {
      consecutiveReclaims += 1;
      continue;
    }
    consecutiveReclaims = 0;

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new SessionLockTimeoutError(lockPath, timeoutMs, describeHolder(lockPath));
    }
    sleepMs(Math.min(retryMs, remaining));
  }
}

/** Run `action` while holding the cross-process per-session lock.
 *  Always releases on return or throw; never executes `action` on timeout. */
export function withSessionLock<T>(
  id: string,
  root: string,
  action: () => T,
  opts: SessionLockOpts = {},
): T {
  const handle = acquireSessionLock(id, root, opts);
  try {
    return action();
  } finally {
    handle.release();
  }
}
