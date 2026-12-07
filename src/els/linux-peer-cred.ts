/**
 * FU-ELS-LINUX-PEER-CRED — Linux `SO_PEERCRED` / `SO_PEERPIDFD` and `/proc` ancestry verification for `els/server`.
 *
 * Mirrors Darwin `LOCAL_PEERPID` + `proc_pidinfo` semantics with strict fail-closed guarantees:
 * - Parses `/proc/<pid>/stat` from the LAST `)` so process names with spaces or parens never shift fields.
 * - Uses `/proc/sys/kernel/random/boot_id` + monotonic `starttime` ticks (`bootTag:starttimeTicks`) for process
 *   generation stamps so NTP / wall-clock adjustments to `/proc/stat` `btime` never invalidate live processes.
 * - Rejects zombie (`Z`) / dead (`X`/`x`) states, missing `boot_id`, and unreadable `/proc` files.
 * - Verifies freshly spawned Linux CLIs (within 1 kernel tick) via `SO_PEERPIDFD` when supported by the kernel,
 *   eliminating PID-reuse ambiguity without rejecting legitimate sub-10ms callers.
 * - Requires a live controlling TTY (`tty_nr !== 0`) for human read-ancestry `ProcessIdentity`,
 *   while allowing daemon processes without a TTY in `readLinuxProcessStartStamp` and `readLinuxRuntimeProcessIdentity`.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ElsLinuxPeerCredPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly supportedPlatforms: readonly string[];
  readonly solSocket: number;
  readonly soPeercred: number;
  readonly soPeerpidfd: number;
  readonly ucredBytes: number;
  readonly defaultClkTck: number;
  readonly libcCandidates: readonly string[];
  readonly requireControllingTtyForReadAncestry: boolean;
  readonly rejectZombieOrDead: boolean;
  readonly requireBootId: boolean;
  readonly requireBootTime: boolean;
  readonly failClosedOnUnreadableProc: boolean;
}

const defaultLinuxPeerCredPolicy = (): ElsLinuxPeerCredPolicy => ({
  schema: 1,
  policyId: 'els-linux-peer-cred',
  supportedPlatforms: ['darwin', 'linux'],
  solSocket: 1,
  soPeercred: 17,
  soPeerpidfd: 77,
  ucredBytes: 12,
  defaultClkTck: 100,
  libcCandidates: ['libc.so.6', 'libc.musl-x86_64.so.1', 'libc.musl-aarch64.so.1', 'libc.so'],
  requireControllingTtyForReadAncestry: true,
  rejectZombieOrDead: true,
  requireBootId: true,
  requireBootTime: true,
  failClosedOnUnreadableProc: true,
});

export const ELS_LINUX_PEER_CRED_POLICY_PATH = resolve(
  import.meta.dir,
  '../..',
  'graphs/policies/els-linux-peer-cred.yaml',
);

let cachedDefaultLinuxPeerCredPolicy: ElsLinuxPeerCredPolicy | null = null;

export function loadElsLinuxPeerCredPolicy(
  policyPath = ELS_LINUX_PEER_CRED_POLICY_PATH,
): ElsLinuxPeerCredPolicy {
  const isDefaultPath = policyPath === ELS_LINUX_PEER_CRED_POLICY_PATH;
  if (isDefaultPath && cachedDefaultLinuxPeerCredPolicy) return cachedDefaultLinuxPeerCredPolicy;
  const fb = defaultLinuxPeerCredPolicy();
  if (!existsSync(policyPath)) {
    if (isDefaultPath) cachedDefaultLinuxPeerCredPolicy = fb;
    return fb;
  }
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    schema?: unknown;
    policy_id?: unknown;
    platforms?: { supported?: unknown };
    linux?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object') {
    if (isDefaultPath) cachedDefaultLinuxPeerCredPolicy = fb;
    return fb;
  }
  const lx = raw.linux ?? {};
  const bool = (key: string, fallback: boolean): boolean =>
    typeof lx[key] === 'boolean' ? (lx[key] as boolean) : fallback;
  const posInt = (key: string, fallback: number): number => {
    const val = lx[key];
    return typeof val === 'number' && Number.isSafeInteger(val) && val > 0 ? val : fallback;
  };
  const supported = Array.isArray(raw.platforms?.supported)
    ? raw.platforms.supported.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : fb.supportedPlatforms;
  const libcCandidates = Array.isArray(lx.libc_candidates)
    ? lx.libc_candidates.filter((c): c is string => typeof c === 'string' && c.length > 0)
    : fb.libcCandidates;
  const loaded: ElsLinuxPeerCredPolicy = {
    schema: typeof raw.schema === 'number' ? raw.schema : fb.schema,
    policyId: typeof raw.policy_id === 'string' ? raw.policy_id : fb.policyId,
    supportedPlatforms: supported.length ? supported : fb.supportedPlatforms,
    solSocket: posInt('sol_socket', fb.solSocket),
    soPeercred: posInt('so_peercred', fb.soPeercred),
    soPeerpidfd: posInt('so_peerpidfd', fb.soPeerpidfd),
    ucredBytes: posInt('ucred_bytes', fb.ucredBytes),
    defaultClkTck: posInt('default_clk_tck', fb.defaultClkTck),
    libcCandidates: libcCandidates.length ? libcCandidates : fb.libcCandidates,
    requireControllingTtyForReadAncestry: bool(
      'require_controlling_tty_for_read_ancestry',
      fb.requireControllingTtyForReadAncestry,
    ),
    rejectZombieOrDead: bool('reject_zombie_or_dead', fb.rejectZombieOrDead),
    requireBootId: bool('require_boot_id', fb.requireBootId),
    requireBootTime: bool('require_boot_time', fb.requireBootTime),
    failClosedOnUnreadableProc: bool('fail_closed_on_unreadable_proc', fb.failClosedOnUnreadableProc),
  };
  if (isDefaultPath) cachedDefaultLinuxPeerCredPolicy = loaded;
  return loaded;
}

/** Check whether peer-credential ancestry verification is enabled for `platform` under the declarative policy. */
export function isLinuxPeerPlatformSupported(
  platform: string,
  policy: ElsLinuxPeerCredPolicy = loadElsLinuxPeerCredPolicy(),
): boolean {
  return policy.supportedPlatforms.includes(platform);
}

export interface LinuxSoPeerCred {
  readonly pid: number;
  readonly uid: number;
  readonly gid: number;
}

/** Decode Linux `SO_PEERCRED` (`struct ucred { pid_t pid; uid_t uid; gid_t gid; }`). Fails closed on any mismatch. */
export function decodeLinuxSoPeerCred(
  words: Int32Array | Uint32Array,
  returnedLen: number,
  rc: number,
  policy: ElsLinuxPeerCredPolicy = loadElsLinuxPeerCredPolicy(),
): LinuxSoPeerCred | undefined {
  if (rc !== 0 || returnedLen !== policy.ucredBytes || words.length < 3) return undefined;
  const pid = words[0]!;
  const uid = words[1]! >>> 0;
  const gid = words[2]! >>> 0;
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  return { pid, uid, gid };
}

export type LinuxSockOptReader = (
  fd: number,
  level: number,
  optname: number,
  outWords: Int32Array,
) => { rc: number; len: number };

export interface LinuxGetsockoptHandle {
  readonly getsockopt: (fd: number, level: number, optname: number, outPtr: unknown, lenPtr: unknown) => number;
  readonly closeFd?: (fd: number) => number;
  readonly close?: () => void;
}

/** Resolve `getsockopt` + `close` across glibc and musl libc candidates (cached for default loader). */
let cachedLibcHandle: LinuxGetsockoptHandle | null = null;
export function openLinuxLibcGetsockopt(
  candidates: readonly string[] = loadElsLinuxPeerCredPolicy().libcCandidates,
  openFn?: (libName: string) => LinuxGetsockoptHandle,
): LinuxGetsockoptHandle | undefined {
  if (!openFn && cachedLibcHandle) return cachedLibcHandle;
  for (const name of candidates) {
    try {
      if (openFn) {
        return openFn(name);
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi');
      const lib = dlopen(name, {
        getsockopt: {
          args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr],
          returns: FFIType.i32,
        },
        close: {
          args: [FFIType.i32],
          returns: FFIType.i32,
        },
      });
      const handle: LinuxGetsockoptHandle = {
        getsockopt: (fd, level, optname, outPtr, lenPtr) =>
          lib.symbols.getsockopt(fd, level, optname, outPtr as never, lenPtr as never),
        closeFd: (fd) => lib.symbols.close(fd),
        close: () => lib.close(),
      };
      cachedLibcHandle = handle;
      return handle;
    } catch {
      // Try next libc candidate (e.g., glibc -> musl on Alpine Linux).
    }
  }
  return undefined;
}

/** Query Linux `SO_PEERCRED` on a connected Unix domain socket (glibc + musl compatible). */
export function readLinuxSoPeerCred(
  socket: Socket,
  reader?: LinuxSockOptReader,
  policy: ElsLinuxPeerCredPolicy = loadElsLinuxPeerCredPolicy(),
): LinuxSoPeerCred | undefined {
  try {
    const fd = (socket as unknown as { _handle?: { fd?: number } })._handle?.fd;
    if (!Number.isInteger(fd) || fd! < 0) return undefined;
    const words = new Int32Array(3);
    if (reader) {
      const { rc, len } = reader(fd!, policy.solSocket, policy.soPeercred, words);
      return decodeLinuxSoPeerCred(words, len, rc, policy);
    }
    if (process.platform !== 'linux') return undefined;
    const handle = openLinuxLibcGetsockopt(policy.libcCandidates);
    if (!handle) return undefined;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ptr } = require('bun:ffi') as typeof import('bun:ffi');
    const len = new Uint32Array([words.byteLength]);
    const rc = handle.getsockopt(fd!, policy.solSocket, policy.soPeercred, ptr(words), ptr(len));
    return decodeLinuxSoPeerCred(words, len[0] ?? 0, rc, policy);
  } catch {
    return undefined;
  }
}

/** Parse live PID from `/proc/self/fdinfo/<pidfd>`. Returns undefined for reaped (`-1`) or malformed entries. */
export function parseLinuxPidfdPid(fdinfoRaw: string): number | undefined {
  for (const line of fdinfoRaw.split(/\r?\n/)) {
    const match = /^Pid:\s*(-?\d+)\b/.exec(line.trim());
    if (match) {
      const pid = Number(match[1]);
      return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
    }
  }
  return undefined;
}

/**
 * Query Linux `SO_PEERPIDFD` (Linux 6.5+) to verify that the exact kernel `struct pid` that
 * connected to `socket` is still alive, returning its live PID (immune to PID reuse).
 */
export function readLinuxPeerPidfdPid(
  socket: Socket,
  opts: {
    readonly reader?: LinuxSockOptReader;
    readonly readText?: (path: string) => string;
    readonly closeFd?: (fd: number) => void;
    readonly procRoot?: string;
    readonly policy?: ElsLinuxPeerCredPolicy;
  } = {},
): number | undefined {
  const policy = opts.policy ?? loadElsLinuxPeerCredPolicy();
  const procRoot = opts.procRoot ?? '/proc';
  const readText = opts.readText ?? defaultReadText;
  let pidfd = -1;
  let closer: ((fd: number) => void) | undefined = opts.closeFd;
  try {
    const fd = (socket as unknown as { _handle?: { fd?: number } })._handle?.fd;
    if (!Number.isInteger(fd) || fd! < 0) return undefined;
    const words = new Int32Array(1);
    if (opts.reader) {
      const { rc, len } = opts.reader(fd!, policy.solSocket, policy.soPeerpidfd, words);
      if (rc !== 0 || len !== words.byteLength || words[0]! < 0) return undefined;
      pidfd = words[0]!;
    } else {
      if (process.platform !== 'linux') return undefined;
      const handle = openLinuxLibcGetsockopt(policy.libcCandidates);
      if (!handle) return undefined;
      closer = handle.closeFd ? (f) => { handle.closeFd!(f); } : undefined;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { ptr } = require('bun:ffi') as typeof import('bun:ffi');
      const len = new Uint32Array([words.byteLength]);
      const rc = handle.getsockopt(fd!, policy.solSocket, policy.soPeerpidfd, ptr(words), ptr(len));
      if (rc !== 0 || (len[0] ?? 0) !== words.byteLength || words[0]! < 0) return undefined;
      pidfd = words[0]!;
    }
    return parseLinuxPidfdPid(readText(join(procRoot, 'self', 'fdinfo', String(pidfd))));
  } catch {
    return undefined;
  } finally {
    if (pidfd >= 0 && closer) {
      try { closer(pidfd); } catch { /* ignore close error */ }
    }
  }
}

/**
 * Verify a freshly spawned Linux peer (within 1 kernel tick of `beforePidLookup`) using `SO_PEERPIDFD`:
 * only accepts if `SO_PEERPIDFD` confirms the exact connected `struct pid` is STILL alive AFTER reading
 * `/proc/<pid>/stat` and the generation stamp is unchanged, preventing any PID-reuse race.
 */
export function verifyLinuxFreshPeerBaseline<T extends { readonly pid: number; readonly start: string }>(
  socket: Socket,
  pid: number | undefined,
  initial: T | undefined,
  readIdentity: (pid: number | undefined) => T | undefined,
  peerPidfdPid?: (socket: Socket) => number | undefined,
): T | undefined {
  if (!pid || !initial || initial.pid !== pid) return undefined;
  const readPidfd = peerPidfdPid ?? (process.platform === 'linux' ? (s: Socket) => readLinuxPeerPidfdPid(s) : undefined);
  if (!readPidfd) return undefined;
  try {
    const beforePid = readPidfd(socket);
    if (beforePid !== pid) return undefined;
    const confirmed = readIdentity(pid);
    if (!confirmed || confirmed.pid !== pid || confirmed.start !== initial.start) return undefined;
    const afterPid = readPidfd(socket);
    if (afterPid !== pid) return undefined;
    return confirmed;
  } catch {
    return undefined;
  }
}

export interface ParsedLinuxProcStat {
  readonly pid: number;
  readonly comm: string;
  readonly state: string;
  readonly ppid: number;
  readonly pgrp: number;
  readonly session: number;
  readonly ttyNr: number;
  readonly starttimeTicks: bigint;
}

/** Parse `/proc/<pid>/stat` safely even when `comm` contains spaces or parentheses. */
export function parseLinuxProcStat(raw: string): ParsedLinuxProcStat | undefined {
  const trimmed = raw.trim();
  const openIdx = trimmed.indexOf('(');
  const closeIdx = trimmed.lastIndexOf(')');
  if (openIdx <= 0 || closeIdx <= openIdx) return undefined;
  const pidStr = trimmed.slice(0, openIdx).trim();
  if (!/^\d+$/.test(pidStr)) return undefined;
  const pid = Number(pidStr);
  if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
  const comm = trimmed.slice(openIdx + 1, closeIdx);
  if (!comm) return undefined;
  const rest = trimmed.slice(closeIdx + 1).trim().split(/\s+/);
  // Fields after `(comm)`: [0]=state, [1]=ppid, [2]=pgrp, [3]=session, [4]=tty_nr, ..., [19]=starttime.
  if (rest.length < 20) return undefined;
  const state = rest[0]!;
  const ppid = Number(rest[1]);
  const pgrp = Number(rest[2]);
  const session = Number(rest[3]);
  const ttyNr = Number(rest[4]);
  const startRaw = rest[19]!;
  if (!/^\d+$/.test(startRaw)) return undefined;
  if (
    !Number.isSafeInteger(ppid) || ppid < 0
    || !Number.isSafeInteger(pgrp)
    || !Number.isSafeInteger(session)
    || !Number.isSafeInteger(ttyNr)
  ) {
    return undefined;
  }
  return {
    pid,
    comm,
    state,
    ppid,
    pgrp,
    session,
    ttyNr,
    starttimeTicks: BigInt(startRaw),
  };
}

/**
 * Parse `/proc/sys/kernel/random/boot_id` into a deterministic positive 30-bit boot tag.
 * Unlike `/proc/stat` `btime`, `boot_id` is generated once per kernel boot and never shifts on NTP/clock jumps.
 */
export function parseLinuxBootIdTag(bootIdRaw: string): number | undefined {
  const trimmed = bootIdRaw.trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)) return undefined;
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return (hash & 0x3fffffff) || 1;
}

/** Parse `btime <unix_sec>` from `/proc/stat`. */
export function parseLinuxBootTimeSec(procStatRaw: string): bigint | undefined {
  for (const line of procStatRaw.split(/\r?\n/)) {
    const match = /^btime\s+(\d+)\b/.exec(line.trim());
    if (match) {
      const val = BigInt(match[1]!);
      return val > 0n ? val : undefined;
    }
  }
  return undefined;
}

/** Parse real UID (`Uid:\t<real>\t<eff>\t<saved>\t<fs>`) from `/proc/<pid>/status`. */
export function parseLinuxRealUid(procStatusRaw: string): number | undefined {
  for (const line of procStatusRaw.split(/\r?\n/)) {
    const match = /^Uid:\s*(\d+)\b/.exec(line.trim());
    if (match) {
      const uid = Number(match[1]);
      return Number.isSafeInteger(uid) && uid >= 0 ? uid : undefined;
    }
  }
  return undefined;
}

/** Parse monotonic uptime in milliseconds from `/proc/uptime` (centisecond precision). */
export function parseLinuxUptimeMs(procUptimeRaw: string): number | undefined {
  const first = procUptimeRaw.trim().split(/\s+/)[0];
  if (!first || !/^\d+(?:\.\d+)?$/.test(first)) return undefined;
  const seconds = Number(first);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.round(seconds * 1000);
}

/**
 * Convert Linux boot tag + monotonic start ticks into a clock-step-invariant `bootTag:starttimeTicks`
 * generation stamp (matching `/^\d+:\d+$/`) and a fail-closed upper-bound epoch ms (`startedMs`).
 *
 * - `start` NEVER depends on `/proc/stat` `btime`, so NTP / `clock_settime` jumps cannot invalidate live processes.
 * - When `/proc/uptime` (`uptimeMs` + `nowMs`) is available, `startedMs` uses the centisecond monotonic clock
 *   (`nowMs - ageMs + tickMs - 1`) so processes from any earlier kernel tick pass `baselineBeforePidLookup`
 *   while same-tick PID reuse remains blocked unless verified by `SO_PEERPIDFD`.
 * - When `/proc/uptime` is unavailable, falls back to `btime` plus its conservative 1s floor bound.
 */
export function linuxTicksToStartStamp(
  bootTag: number,
  starttimeTicks: bigint,
  clkTck: number,
  monotonic?: { readonly uptimeMs: number; readonly nowMs: number },
  bootTimeSec?: bigint,
): { readonly start: string; readonly startedMs: number } | undefined {
  if (!Number.isSafeInteger(bootTag) || bootTag <= 0 || starttimeTicks < 0n || !Number.isSafeInteger(clkTck) || clkTck <= 0) {
    return undefined;
  }
  const tck = BigInt(clkTck);
  const start = `${bootTag}:${starttimeTicks}`;
  const tickUpperErrorMs = Math.ceil(1000 / clkTck);
  if (monotonic && Number.isFinite(monotonic.uptimeMs) && Number.isFinite(monotonic.nowMs)) {
    const startSinceBootMs = Number((starttimeTicks * 1000n) / tck);
    const ageMs = monotonic.uptimeMs - startSinceBootMs;
    return {
      start,
      startedMs: Math.ceil(monotonic.nowMs - ageMs) + tickUpperErrorMs - 1,
    };
  }
  if (bootTimeSec === undefined || bootTimeSec <= 0n) return undefined;
  const sec = bootTimeSec + starttimeTicks / tck;
  const usec = ((starttimeTicks % tck) * 1_000_000n) / tck;
  if (sec <= 0n || usec < 0n || usec >= 1_000_000n) return undefined;
  const btimeUpperErrorMs = 1000;
  return {
    start,
    startedMs: Number(sec * 1000n + usec / 1000n) + btimeUpperErrorMs + tickUpperErrorMs,
  };
}

export interface LinuxProcReadOptions {
  readonly procRoot?: string;
  readonly clkTck?: number;
  readonly readText?: (path: string) => string;
  readonly nowMs?: () => number;
  readonly policy?: ElsLinuxPeerCredPolicy;
}

export interface LinuxProcessIdentityResult {
  readonly pid: number;
  readonly ppid: number;
  readonly session: number;
  readonly tty: number;
  readonly start: string;
  readonly startedMs: number;
}

export interface LinuxRuntimeProcessResult {
  readonly pid: number;
  readonly ppid: number;
  readonly uid: number;
  readonly start: string;
  readonly startedMs: number;
  readonly name: string;
}

function defaultReadText(path: string): string {
  return readFileSync(path, 'utf8');
}

function isZombieOrDead(state: string): boolean {
  return state === 'Z' || state === 'X' || state === 'x';
}

function readBootIdTag(
  procRoot: string,
  readText: (path: string) => string,
  policy: ElsLinuxPeerCredPolicy,
): number | undefined {
  try {
    const tag = parseLinuxBootIdTag(readText(join(procRoot, 'sys', 'kernel', 'random', 'boot_id')));
    if (tag !== undefined) return tag;
  } catch {
    // Missing or unreadable boot_id.
  }
  return policy.requireBootId ? undefined : 1;
}

function readOptionalMonotonic(
  procRoot: string,
  readText: (path: string) => string,
  nowMs?: () => number,
): { readonly uptimeMs: number; readonly nowMs: number } | undefined {
  try {
    const uptimeMs = parseLinuxUptimeMs(readText(join(procRoot, 'uptime')));
    if (uptimeMs !== undefined) return { uptimeMs, nowMs: (nowMs ?? Date.now)() };
  } catch {
    // Fall back to /proc/stat btime when /proc/uptime is absent.
  }
  return undefined;
}

function readOptionalBootTimeSec(
  procRoot: string,
  readText: (path: string) => string,
): bigint | undefined {
  try {
    return parseLinuxBootTimeSec(readText(join(procRoot, 'stat')));
  } catch {
    return undefined;
  }
}

/**
 * Read a Linux process identity from `/proc/<pid>/stat` + `/proc/sys/kernel/random/boot_id` + `/proc/uptime`.
 * Generation stamps (`bootTag:starttimeTicks`) are clock-step invariant; `startedMs` bounds birth time fail-closed.
 */
export function readLinuxProcessIdentity(
  pid: number | undefined,
  opts: LinuxProcReadOptions = {},
): LinuxProcessIdentityResult | undefined {
  if (!Number.isSafeInteger(pid) || !pid || pid < 1) return undefined;
  const policy = opts.policy ?? loadElsLinuxPeerCredPolicy();
  if (!policy.failClosedOnUnreadableProc) return undefined;
  const procRoot = opts.procRoot ?? '/proc';
  const readText = opts.readText ?? defaultReadText;
  const clkTck = opts.clkTck ?? policy.defaultClkTck;
  try {
    const statRaw = readText(join(procRoot, String(pid), 'stat'));
    const parsed = parseLinuxProcStat(statRaw);
    if (!parsed || parsed.pid !== pid) return undefined;
    if (policy.rejectZombieOrDead && isZombieOrDead(parsed.state)) return undefined;
    if (parsed.session <= 0) return undefined;
    if (policy.requireControllingTtyForReadAncestry && parsed.ttyNr === 0) return undefined;
    const bootTag = readBootIdTag(procRoot, readText, policy);
    if (bootTag === undefined) return undefined;
    const monotonic = readOptionalMonotonic(procRoot, readText, opts.nowMs);
    const bootSec = monotonic ? undefined : readOptionalBootTimeSec(procRoot, readText);
    if (!monotonic && policy.requireBootTime && bootSec === undefined) return undefined;
    const stamp = linuxTicksToStartStamp(bootTag, parsed.starttimeTicks, clkTck, monotonic, bootSec);
    if (!stamp) return undefined;
    return {
      pid: parsed.pid,
      ppid: parsed.ppid,
      session: parsed.session,
      tty: parsed.ttyNr,
      start: stamp.start,
      startedMs: stamp.startedMs,
    };
  } catch {
    return undefined;
  }
}

/** Read a clock-step-invariant Linux daemon/process start stamp (`bootTag:starttimeTicks`) without requiring a TTY. */
export function readLinuxProcessStartStamp(
  pid: number | undefined,
  opts: LinuxProcReadOptions = {},
): string | undefined {
  if (!Number.isSafeInteger(pid) || !pid || pid < 1) return undefined;
  const policy = opts.policy ?? loadElsLinuxPeerCredPolicy();
  if (!policy.failClosedOnUnreadableProc) return undefined;
  const procRoot = opts.procRoot ?? '/proc';
  const readText = opts.readText ?? defaultReadText;
  try {
    const parsed = parseLinuxProcStat(readText(join(procRoot, String(pid), 'stat')));
    if (!parsed || parsed.pid !== pid) return undefined;
    if (policy.rejectZombieOrDead && isZombieOrDead(parsed.state)) return undefined;
    const bootTag = readBootIdTag(procRoot, readText, policy);
    if (bootTag === undefined) return undefined;
    return `${bootTag}:${parsed.starttimeTicks}`;
  } catch {
    return undefined;
  }
}

/** Read Linux runtime process identity (`pid`, `ppid`, `uid`, `start`, `startedMs`, `name`) without requiring a TTY. */
export function readLinuxRuntimeProcessIdentity(
  pid: number | undefined,
  opts: LinuxProcReadOptions = {},
): LinuxRuntimeProcessResult | undefined {
  if (!Number.isSafeInteger(pid) || !pid || pid < 1) return undefined;
  const policy = opts.policy ?? loadElsLinuxPeerCredPolicy();
  if (!policy.failClosedOnUnreadableProc) return undefined;
  const procRoot = opts.procRoot ?? '/proc';
  const readText = opts.readText ?? defaultReadText;
  const clkTck = opts.clkTck ?? policy.defaultClkTck;
  try {
    const parsed = parseLinuxProcStat(readText(join(procRoot, String(pid), 'stat')));
    if (!parsed || parsed.pid !== pid) return undefined;
    if (policy.rejectZombieOrDead && isZombieOrDead(parsed.state)) return undefined;
    const uid = parseLinuxRealUid(readText(join(procRoot, String(pid), 'status')));
    if (uid === undefined) return undefined;
    const bootTag = readBootIdTag(procRoot, readText, policy);
    if (bootTag === undefined) return undefined;
    const monotonic = readOptionalMonotonic(procRoot, readText, opts.nowMs);
    const bootSec = monotonic ? undefined : readOptionalBootTimeSec(procRoot, readText);
    if (!monotonic && policy.requireBootTime && bootSec === undefined) return undefined;
    const stamp = linuxTicksToStartStamp(bootTag, parsed.starttimeTicks, clkTck, monotonic, bootSec);
    if (!stamp) return undefined;
    return {
      pid: parsed.pid,
      ppid: parsed.ppid,
      uid,
      start: stamp.start,
      startedMs: stamp.startedMs,
      name: parsed.comm,
    };
  } catch {
    return undefined;
  }
}
