// ELN-DEFUNCT-REAP (0.4.7 P1 · #40491 FU) — exact-PID zombie (<defunct>) child reaper for long-lived `eln` TUI sessions.
//
// Root cause:
//   1. `execInPlace` (`execve`, #40069) keeps the TUI's PID across self-restarts (installed-moved, seat migrate, and
//      loop-watchdog hard-stall restarts). Any child spawned before `execve` — such as `fast-repl-child.ts` when the
//      watchdog fires, or detached `opTurnEndEnforce` / `refreshProbe` / `needs-human` children — remains a direct child
//      of the same PID (`PPID == process.pid`), but the new Bun image has no record of it and never calls `waitpid`.
//   2. Once that pre-exec (or otherwise unowned) child exits, it stays `<defunct>` (`Z` / `Z+`) forever until the pane dies.
//
// Invariant (exit-code ownership):
//   - NEVER call `waitpid(-1)` or `waitpid(0)` — indiscriminate reaping steals exit status from `RunShell` / `Bash` /
//     `FileCaptureEngine` / `LocalChatSession`.
//   - Active owned child PIDs register via `registerOwnedChildPid(pid)` until their own exit/close settles; the reaper
//     skips every registered PID unconditionally.
//   - Only exact positive PIDs that are (a) pre-exec children (from `ELANOUS_PRE_EXEC_CHILD_PIDS` or boot-time snapshot
//     taken before the TUI spawns its own children) or (b) unowned zombies observed past `orphanZombieGraceMs` are reaped
//     via `waitpid(exactPid, &status, WNOHANG)`.
//
// No TUI imports: `exec-in-place.ts` imports `preparePreExecReap` from the loop-watchdog worker thread too.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** Env variable carrying live direct child PIDs across an in-place `execve` restart. */
export const PRE_EXEC_CHILD_PIDS_ENV = 'ELANOUS_PRE_EXEC_CHILD_PIDS';

// 출처: POSIX <sys/wait.h> (Darwin/Linux) — non-blocking waitpid flag
const POSIX_WNOHANG = 1; // not-policy: OS ABI constant WNOHANG on darwin and linux
// 출처: ELN-DEFUNCT-REAP — upper bound on serialized pre-exec PID list in env
const MAX_PRE_EXEC_PIDS = 512; // not-policy: bounded env payload safety cap
// 출처: ELN-DEFUNCT-REAP — ps subprocess read timeout
const PS_TIMEOUT_MS = 5_000; // not-policy: synchronous diagnostic ps guard
// 출처: ELN-DEFUNCT-REAP — grace window before reaping an unowned non-pre-exec zombie
export const DEFAULT_ORPHAN_ZOMBIE_GRACE_MS = 5_000; // not-policy: runtime waitpid delivery margin
// 출처: ELN-DEFUNCT-REAP — periodic background sweep cadence (unref'd)
export const DEFAULT_REAP_INTERVAL_MS = 15_000; // not-policy: low-overhead background sweep timer
// 출처: ELN-DEFUNCT-REAP — post-execve fast follow-up sweeps for children exiting right after execve
const BOOT_FOLLOWUP_DELAYS_MS: readonly number[] = [250, 1_500]; // not-policy: post-execve exit settle delays

export interface DirectChildSnapshot {
  readonly pid: number;
  readonly stat: string;
  readonly zombie: boolean;
}

export type ReapExactOutcome = 'reaped' | 'still-alive' | 'not-child' | 'unsupported';

export interface DefunctReapSweepResult {
  readonly reaped: readonly number[];
  readonly pendingPreExec: readonly number[];
  readonly observedOrphans: readonly number[];
  readonly skippedOwned: readonly number[];
}

export interface DefunctReaper {
  sweep(now?: number): DefunctReapSweepResult;
  start(): void;
  stop(): void;
  readonly preExecPids: ReadonlySet<number>;
}

export interface DefunctReaperOptions {
  readonly parentPid?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readChildren?: (parentPid: number) => readonly DirectChildSnapshot[];
  readonly reapPid?: (pid: number) => ReapExactOutcome;
  readonly isOwned?: (pid: number) => boolean;
  readonly now?: () => number;
  readonly orphanZombieGraceMs?: number;
  readonly intervalMs?: number;
  readonly followupDelaysMs?: readonly number[];
  readonly onReaped?: (pids: readonly number[]) => void;
}

// ── Owned child PID registry (preserves RunShell / Bash / LocalChatSession exit-code ownership) ──

const ownedChildRefCounts = new Map<number, number>();
const onOwnedPidRegistered = new Set<(pid: number) => void>();

/** Register a child PID owned by this process image (RunShell / Bash / FileCaptureEngine / LocalChatSession).
 *  Returns an idempotent release function called once the child's exit/close handler has settled. */
export function registerOwnedChildPid(pid: number | undefined): () => void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return () => {};
  ownedChildRefCounts.set(pid, (ownedChildRefCounts.get(pid) ?? 0) + 1);
  for (const listener of onOwnedPidRegistered) {
    try { listener(pid); } catch { /* listener cannot affect child spawn */ }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (ownedChildRefCounts.get(pid) ?? 0) - 1;
    if (next <= 0) ownedChildRefCounts.delete(pid);
    else ownedChildRefCounts.set(pid, next);
  };
}

export function isOwnedChildPid(pid: number): boolean {
  return (ownedChildRefCounts.get(pid) ?? 0) > 0;
}

export function _resetOwnedChildPidsForTesting(): void {
  ownedChildRefCounts.clear();
}

// ── Pure parsers ──

export function parsePreExecChildPids(raw: string | undefined): number[] {
  if (!raw) return [];
  const seen = new Set<number>();
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!/^\d+$/u.test(trimmed)) continue;
    const pid = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(pid) && pid > 0) seen.add(pid);
    if (seen.size >= MAX_PRE_EXEC_PIDS) break;
  }
  return [...seen].sort((a, b) => a - b);
}

export function formatPreExecChildPids(pids: Iterable<number>): string {
  const seen = new Set<number>();
  for (const pid of pids) {
    if (Number.isSafeInteger(pid) && pid > 0) seen.add(pid);
    if (seen.size >= MAX_PRE_EXEC_PIDS) break;
  }
  return [...seen].sort((a, b) => a - b).join(',');
}

/** Parse `ps -axo pid,ppid,stat` rows belonging directly to `parentPid`. */
export function parseDirectChildrenPs(psOutput: string, parentPid: number): DirectChildSnapshot[] {
  if (!Number.isInteger(parentPid) || parentPid <= 0) return [];
  const out: DirectChildSnapshot[] = [];
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)/u.exec(line);
    if (!match) continue;
    const pid = Number.parseInt(match[1]!, 10);
    const ppid = Number.parseInt(match[2]!, 10);
    const stat = match[3]!;
    if (ppid !== parentPid || !Number.isSafeInteger(pid) || pid <= 0 || pid === parentPid) continue;
    out.push({ pid, stat, zombie: /Z/u.test(stat) });
  }
  return out;
}

/** ELN-TUI-TYPING-LATENCY — Linux reads its own children from /proc (/proc/<pid>/task/<tid>/children ⊕ each child's
 *  stat): no `ps -ax` of the whole host, which blocked the TUI loop ~100–150 ms every sweep on a busy host (hundreds of
 *  processes). Null when /proc cannot answer (no CONFIG_PROC_CHILDREN, not Linux) → the `ps` read. */
export function readDirectChildrenFromProc(parentPid: number, procRoot = '/proc'): DirectChildSnapshot[] | null {
  if (process.platform !== 'linux' && procRoot === '/proc') return null;
  try {
    const pids = new Set<number>();
    for (const tid of readdirSync(`${procRoot}/${parentPid}/task`)) {
      for (const token of readFileSync(`${procRoot}/${parentPid}/task/${tid}/children`, 'utf8').split(/\s+/u)) {
        const pid = Number.parseInt(token, 10);
        if (Number.isSafeInteger(pid) && pid > 0 && pid !== parentPid) pids.add(pid);
      }
    }
    const out: DirectChildSnapshot[] = [];
    for (const pid of [...pids].sort((a, b) => a - b)) {
      let stat: string;
      try { stat = readFileSync(`${procRoot}/${pid}/stat`, 'utf8'); }
      catch { continue; } // reaped between the two reads
      const close = stat.lastIndexOf(')');
      const state = close >= 0 ? stat.slice(close + 2, close + 3) : '';
      if (!state) continue;
      out.push({ pid, stat: state, zombie: state === 'Z' });
    }
    return out;
  } catch {
    return null;
  }
}

/** Read direct child processes of `parentPid` (Linux: /proc; else `ps -axo pid,ppid,stat`). Fail-soft on error or win32. */
export function readDirectChildren(parentPid: number = process.pid): DirectChildSnapshot[] {
  if (process.platform === 'win32' || !Number.isInteger(parentPid) || parentPid <= 0) return [];
  const fromProc = readDirectChildrenFromProc(parentPid);
  if (fromProc) return fromProc;
  try {
    const res = spawnSync('ps', ['-axo', 'pid,ppid,stat'], { encoding: 'utf8', timeout: PS_TIMEOUT_MS });
    if (res.status !== 0 || typeof res.stdout !== 'string') return [];
    return parseDirectChildrenPs(res.stdout, parentPid);
  } catch {
    return [];
  }
}

// ── Exact-PID POSIX waitpid (WNOHANG) ──

type WaitpidSymbol = (pid: number, statusPtr: unknown, options: number) => number;
let cachedWaitpid: { fn: WaitpidSymbol; statusBuf: Int32Array; ptr: (buf: Int32Array) => unknown } | null | undefined;

function loadPosixWaitpid(): typeof cachedWaitpid {
  if (cachedWaitpid !== undefined) return cachedWaitpid;
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    cachedWaitpid = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffi = require('bun:ffi') as typeof import('bun:ffi');
    const lib = ffi.dlopen(process.platform === 'darwin' ? 'libc.dylib' : 'libc.so.6', {
      waitpid: { args: [ffi.FFIType.i32, ffi.FFIType.ptr, ffi.FFIType.i32], returns: ffi.FFIType.i32 },
    });
    cachedWaitpid = {
      fn: lib.symbols.waitpid as unknown as WaitpidSymbol,
      statusBuf: new Int32Array(1),
      ptr: (buf) => ffi.ptr(buf),
    };
  } catch {
    cachedWaitpid = null;
  }
  return cachedWaitpid;
}

/** Reap ONE exact positive child PID via non-blocking `waitpid(pid, &status, WNOHANG)`.
 *  Refuses `pid <= 0` structurally — indiscriminate `waitpid(-1)` / `waitpid(0)` is impossible. */
export function reapExactPid(pid: number): ReapExactOutcome {
  if (!Number.isInteger(pid) || pid <= 0) return 'unsupported';
  const wp = loadPosixWaitpid();
  if (!wp) return 'unsupported';
  try {
    const rc = wp.fn(pid, wp.ptr(wp.statusBuf), POSIX_WNOHANG);
    if (rc === pid) return 'reaped';
    if (rc === 0) return 'still-alive';
    return 'not-child';
  } catch {
    return 'unsupported';
  }
}

// ── Pre-execve handoff (called from src/tui/exec-in-place.ts right before libc.execve) ──

export function preparePreExecReap(
  env: Readonly<Record<string, string>>,
  opts: {
    readonly parentPid?: number;
    readonly readChildren?: (parentPid: number) => readonly DirectChildSnapshot[];
    readonly reapPid?: (pid: number) => ReapExactOutcome;
  } = {},
): Record<string, string> {
  const nextEnv: Record<string, string> = { ...env };
  const parentPid = opts.parentPid ?? process.pid;
  const read = opts.readChildren ?? readDirectChildren;
  const reap = opts.reapPid ?? reapExactPid;
  const children = read(parentPid);
  const aliveDirect = new Set<number>();
  for (const child of children) {
    if (child.zombie) {
      // Safe right before execve: the current process image is about to be replaced and no JS handler will run again.
      reap(child.pid);
    } else {
      aliveDirect.add(child.pid);
    }
  }
  // Preserve any previously carried PIDs only if they are still direct live children of this process.
  const carried = parsePreExecChildPids(env[PRE_EXEC_CHILD_PIDS_ENV]).filter((pid) => aliveDirect.has(pid));
  for (const pid of carried) aliveDirect.add(pid);
  if (aliveDirect.size > 0) {
    nextEnv[PRE_EXEC_CHILD_PIDS_ENV] = formatPreExecChildPids(aliveDirect);
  } else {
    delete nextEnv[PRE_EXEC_CHILD_PIDS_ENV];
  }
  return nextEnv;
}

// ── Boot + periodic targeted defunct reaper for `eln` TUI ──

export function createDefunctReaper(opts: DefunctReaperOptions = {}): DefunctReaper {
  const parentPid = opts.parentPid ?? process.pid;
  const env = opts.env ?? process.env;
  const read = opts.readChildren ?? readDirectChildren;
  const reap = opts.reapPid ?? reapExactPid;
  const isOwned = opts.isOwned ?? isOwnedChildPid;
  const nowFn = opts.now ?? Date.now;
  const graceMs = opts.orphanZombieGraceMs ?? DEFAULT_ORPHAN_ZOMBIE_GRACE_MS;
  const intervalMs = opts.intervalMs ?? DEFAULT_REAP_INTERVAL_MS;
  const followupDelays = opts.followupDelaysMs ?? BOOT_FOLLOWUP_DELAYS_MS;

  // Seed pre-exec child PIDs from BOTH the env handoff AND a boot-time snapshot (handles upgrades from older binaries).
  const preExecPids = new Set<number>(parsePreExecChildPids(env[PRE_EXEC_CHILD_PIDS_ENV]));
  for (const child of read(parentPid)) {
    if (!isOwned(child.pid)) preExecPids.add(child.pid);
  }

  const orphanZombieFirstSeenAt = new Map<number, number>();
  const dropIfOwned = (pid: number): void => {
    preExecPids.delete(pid);
    orphanZombieFirstSeenAt.delete(pid);
  };

  let started = false;
  let stopped = false;
  let periodicHandle: ReturnType<typeof setTimeout> | null = null;
  const followupHandles: Array<ReturnType<typeof setTimeout>> = [];

  const scheduleNextPeriodicSweep = (): void => {
    if (stopped || intervalMs <= 0) return;
    periodicHandle = setTimeout(() => {
      periodicHandle = null;
      if (stopped) return;
      sweep();
      scheduleNextPeriodicSweep();
    }, intervalMs);
    periodicHandle.unref?.();
  };

  const sweep = (now: number = nowFn()): DefunctReapSweepResult => {
    const children = read(parentPid);
    const byPid = new Map<number, DirectChildSnapshot>();
    for (const c of children) byPid.set(c.pid, c);

    const reaped: number[] = [];
    const skippedOwned = new Set<number>();
    const observedOrphans: number[] = [];

    // 1. Reap exact PIDs from pre-execve inheritance once they become `<defunct>`.
    for (const pid of [...preExecPids]) {
      if (isOwned(pid)) {
        // OS reused this PID for a child owned by the current image — drop from pre-exec set immediately.
        preExecPids.delete(pid);
        skippedOwned.add(pid);
        continue;
      }
      const snap = byPid.get(pid);
      if (!snap) {
        // Already gone (or PID reused by another parent).
        preExecPids.delete(pid);
        continue;
      }
      if (snap.zombie) {
        const outcome = reap(pid);
        if (outcome === 'reaped') {
          reaped.push(pid);
          preExecPids.delete(pid);
        } else if (outcome === 'not-child') {
          preExecPids.delete(pid);
        }
      }
    }

    // 2. Two-observation grace sweep for any OTHER unowned zombie child of this process.
    const activeOrphanZombies = new Set<number>();
    for (const child of children) {
      if (!child.zombie) continue;
      if (preExecPids.has(child.pid)) continue;
      if (reaped.includes(child.pid)) continue;
      if (isOwned(child.pid)) {
        skippedOwned.add(child.pid);
        orphanZombieFirstSeenAt.delete(child.pid);
        continue;
      }
      activeOrphanZombies.add(child.pid);
      const firstSeen = orphanZombieFirstSeenAt.get(child.pid);
      if (firstSeen === undefined) {
        orphanZombieFirstSeenAt.set(child.pid, now);
        observedOrphans.push(child.pid);
      } else if (now - firstSeen >= graceMs) {
        const outcome = reap(child.pid);
        if (outcome === 'reaped') {
          reaped.push(child.pid);
          orphanZombieFirstSeenAt.delete(child.pid);
        } else if (outcome === 'not-child') {
          orphanZombieFirstSeenAt.delete(child.pid);
        } else {
          observedOrphans.push(child.pid);
        }
      } else {
        observedOrphans.push(child.pid);
      }
    }
    for (const pid of [...orphanZombieFirstSeenAt.keys()]) {
      if (!activeOrphanZombies.has(pid)) orphanZombieFirstSeenAt.delete(pid);
    }

    if (reaped.length > 0) {
      try { opts.onReaped?.(reaped); } catch { /* observer cannot break reaper */ }
    }
    return {
      reaped,
      pendingPreExec: [...preExecPids].sort((a, b) => a - b),
      observedOrphans,
      skippedOwned: [...skippedOwned],
    };
  };

  const start = (): void => {
    if (started || stopped) return;
    started = true;
    onOwnedPidRegistered.add(dropIfOwned);
    sweep();
    for (const delay of followupDelays) {
      if (delay <= 0) continue;
      const t = setTimeout(() => { if (!stopped) sweep(); }, delay);
      t.unref?.();
      followupHandles.push(t);
    }
    scheduleNextPeriodicSweep();
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    onOwnedPidRegistered.delete(dropIfOwned);
    for (const t of followupHandles) clearTimeout(t);
    followupHandles.length = 0;
    if (periodicHandle !== null) {
      clearTimeout(periodicHandle);
      periodicHandle = null;
    }
  };

  return { sweep, start, stop, preExecPids };
}

// Keep double-forked children under the passive REPL so terminateTree can still see them at tab exit.
export function adoptPassiveDescendants(): void {
  if (process.platform !== 'linux') return;
  const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
  const libc = dlopen('libc.so.6', { prctl: { args: ['i32', 'i32', 'i32', 'i32', 'i32'], returns: 'i32' } });
  try {
    if (libc.symbols.prctl(36 /* PR_SET_CHILD_SUBREAPER */, 1, 0, 0, 0)) throw new Error('Cannot supervise passive REPL children');
  } finally { libc.close(); }
}
