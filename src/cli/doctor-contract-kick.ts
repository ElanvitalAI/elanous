// DOCTOR-CONTRACT-CLI-TRIGGER (대표 12-18 08:2x) — the CLI's upgrade doors (내부 문서 `DOCTOR-CONTRACT` §3 T2·T3).
// A PC that only has the CLI (install.ps1 · npm) never sees the desktop setup kit, so the contract difference is carried out from:
//   T2 the Nexus daemon start (every CLI update route ends in a daemon restart) and
//   T3 right after `elanous update` installed a new release.
// Both start `elanous doctor --upgrade --json` as a DETACHED child and never wait for it: a failure changes neither the update's
// exit code nor the daemon's boot. Nothing pending (read from the contract and the state file — no probe) = no child at all.
// Two doors at once: the child holds an OS-owned endpoint (takeDoctorContractLock); the second ends as «busy».
import { createHash } from 'node:crypto';
import { closeSync, constants, openSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { constants as osConstants } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { loadDoctorContract, pendingContractItems, readDoctorContractState, type DoctorContract } from './doctor-contract.js';

export const DOCTOR_UPGRADE_ARGS = ['doctor', '--upgrade', '--json'] as const;

type PlatformKey = 'win32' | 'darwin' | 'linux';
export type DoctorKickDoor = 'daemon-start' | 'after-update';
export interface DoctorKickOutcome { kicked: boolean; door: DoctorKickDoor; reason: string; pending: string[] }
export interface DoctorKickDeps {
  configDir: string;
  /** Starts the child and resolves once it is running (rejects when it could not start). */
  spawnDetached: (args: readonly string[]) => Promise<void>;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  contract?: DoctorContract;
  /** true = start the child even in a test universe (scenes inject a recording spawn). Absent = a test universe never spawns. */
  live?: boolean;
  /** false = skip the pending check here: the caller is an OLDER release that just installed a newer one, so only the new
   *  release's contract can say what is pending — the child decides (nothing pending there = it ends at once). */
  precheck?: boolean;
}

function platformKey(p: NodeJS.Platform): PlatformKey { return p === 'win32' || p === 'darwin' ? p : 'linux'; }

export async function kickDoctorUpgrade(door: DoctorKickDoor, deps: DoctorKickDeps): Promise<DoctorKickOutcome> {
  const env = deps.env ?? process.env;
  let outcome: DoctorKickOutcome;
  try {
    const pending = deps.precheck === false ? [] : pendingContractItems(deps.contract ?? loadDoctorContract(),
      platformKey(deps.platform ?? process.platform), readDoctorContractState(join(deps.configDir, 'doctor-contract.state.json'))).map(i => i.id);
    if (deps.precheck !== false && !pending.length) outcome = { kicked: false, door, reason: 'up to date', pending };
    else if (deps.live === undefined && (env.NODE_ENV === 'test' || Boolean(env.ELANOUS_TEST_HOME?.trim()))) {
      outcome = { kicked: false, door, reason: 'test guard: no live spawn', pending };
    } else {
      await deps.spawnDetached(DOCTOR_UPGRADE_ARGS);
      outcome = { kicked: true, door, reason: 'doctor --upgrade started in background', pending };
    }
  } catch (error) {
    outcome = { kicked: false, door, reason: `kick failed: ${error instanceof Error ? error.message : String(error)}`, pending: [] };
  }
  try { debug.log('doctor.contract', outcome.kicked ? 'kicked' : 'kick-skipped', { ...outcome }, outcome.reason.startsWith('kick failed') ? { level: 'warn' } : undefined); }
  catch { /* observation never blocks the door */ }
  return outcome;
}

/**
 * The lock is ONE OS-owned endpoint per config dir (#47783 r1b/r1cf/r1d · 목자26): the OS frees it the moment the holder ends —
 * crash, kill or exit — so there is no stale lock, no takeover, no age rule, no pid to trust and no candidate list to race over.
 *   win32  — one named pipe \\.\pipe\elanous-doctor-contract-<hash of the config dir> (exclusive · no file)
 *   POSIX  — flock(LOCK_EX|LOCK_NB) on one fixed file <config dir>/doctor-contract.lock (the fd holds it · never unlinked, so the
 *            inode never changes under a holder — same rule as src/auth/setup-link-tokens.ts)
 * In use = busy; the next door tries again.
 */
export const DOCTOR_CONTRACT_LOCK_FILE = 'doctor-contract.lock';
export type DoctorContractLockEndpoint = { kind: 'pipe'; path: string } | { kind: 'flock'; path: string };

export function doctorContractLockEndpoint(configDir: string, platform: NodeJS.Platform = process.platform): DoctorContractLockEndpoint {
  if (platform !== 'win32') return { kind: 'flock', path: join(configDir, DOCTOR_CONTRACT_LOCK_FILE) };
  const h = createHash('sha256').update(configDir).digest('hex').slice(0, 16);
  return { kind: 'pipe', path: `\\\\.\\pipe\\elanous-doctor-contract-${h}` };
}

export type Flock = (fd: number, op: number) => number;
/** One loaded C library: its flock(2) and the calling thread's errno right after a failed call (#47812 r1 must ①). */
export interface FlockLib { flock: Flock; errno: () => number }
/** Opens one C library by name and returns its flock(2) ⊕ errno reader, or throws when that name cannot be loaded here. */
export type OpenLibc = (name: string) => FlockLib;

/**
 * The C library names to try, in order (DOCTOR-CONTRACT-MUSL-FU): macOS = libSystem · Linux = glibc first, then musl (Alpine ·
 * the loader path is the library itself), per CPU. The first one that loads wins; none = DoctorContractLockUnavailable (honest).
 */
export function libcCandidates(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string[] {
  if (platform === 'darwin') return ['/usr/lib/libSystem.B.dylib'];
  const musl = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : arch;
  return ['libc.so.6', `libc.musl-${musl}.so.1`, `/lib/ld-musl-${musl}.so.1`, `/usr/lib/libc.musl-${musl}.so.1`, 'libc.so'];
}

/** Try each candidate; the reasons of every miss travel in the error so the unavailable line says what was tried. */
export function findFlock(candidates: readonly string[], open: OpenLibc): FlockLib {
  const misses: string[] = [];
  for (const name of candidates) {
    try { return open(name); }
    catch (error) { misses.push(`${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); }
  }
  throw new Error(`no C library with flock could be loaded (${misses.join(' · ') || 'no candidates'})`);
}

/** The libc symbol that returns the address of the calling thread's errno: macOS `__error` · glibc and musl `__errno_location`. */
export function errnoSymbol(platform: NodeJS.Platform = process.platform): '__error' | '__errno_location' {
  return platform === 'darwin' ? '__error' : '__errno_location';
}

/** The real opener: flock and the errno-address symbol come from the SAME library findFlock picks. */
export async function osOpenLibc(platform: NodeJS.Platform = process.platform): Promise<OpenLibc> {
  const { dlopen, FFIType, read } = await import('bun:ffi');
  const sym = errnoSymbol(platform);
  return name => {
    const lib = dlopen(name, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 }, [sym]: { args: [], returns: FFIType.ptr } });
    const where = lib.symbols[sym] as unknown as () => number;
    return { flock: lib.symbols.flock as Flock, errno: () => read.i32(where() as never, 0) };
  };
}

let flockLib: FlockLib | undefined;
/** Loaded on first use, never at import (no libc on Windows). */
async function osFlock(): Promise<FlockLib> {
  if (flockLib) return flockLib;
  return (flockLib = findFlock(libcCandidates(), await osOpenLibc()));
}
const LOCK_EX = 2; // not-policy: flock(2) operation bits
const LOCK_NB = 4; // not-policy: flock(2) operation bits

/** The OS lock cannot be had on this machine (libc not loadable · lock file not openable · flock failing for a reason other than
 *  «held by another»). The pass is NOT run without it — the caller reports «unavailable» and the shared state stays untouched. */
export class DoctorContractLockUnavailable extends Error {
  constructor(why: string) { super(`doctor contract lock unavailable: ${why}`); this.name = 'DoctorContractLockUnavailable'; }
}

export type LockRefusal = 'busy' | 'unavailable';
const HOST_ERRNO: Readonly<Record<string, number>> = osConstants.errno as Record<string, number>;
/** «Held by another» on POSIX flock(LOCK_NB) = EWOULDBLOCK (= EAGAIN · this host's numbers — darwin and Linux differ). */
export const FLOCK_BUSY_ERRNOS: ReadonlySet<number> = new Set([HOST_ERRNO.EWOULDBLOCK, HOST_ERRNO.EAGAIN].filter((n): n is number => typeof n === 'number'));
/** Only «held by another» is busy; every other errno (ENOLCK · EBADF · EINVAL · EACCES · …) means the lock cannot be had = unavailable. */
export function flockRefusal(errno: number, busy: ReadonlySet<number> = FLOCK_BUSY_ERRNOS): LockRefusal {
  return busy.has(errno) ? 'busy' : 'unavailable';
}
/** win32 named pipe listen failure: only EADDRINUSE (another holder listens) is busy — EACCES and the rest = unavailable. */
export function pipeRefusal(code: string | undefined): LockRefusal {
  return code === 'EADDRINUSE' ? 'busy' : 'unavailable';
}
function errnoName(errno: number): string {
  return Object.entries(HOST_ERRNO).find(([, n]) => n === errno)?.[0] ?? `errno ${errno}`;
}

/** The win32 listen boundary: starts listening on the pipe; the outcome arrives as the server's 'listening' or 'error' event.
 *  Scenes inject one that emits the OS error a real Windows listen would (#47812 r1b · EACCES vs EADDRINUSE). */
export type PipeListen = (server: Server, path: string) => void;
const defaultPipeListen: PipeListen = (server, path) => { server.listen({ path }); };

/** The child's side: hold the one endpoint, or null = it is held by another (busy). Released by `release()` or by the process ending.
 *  Anything other than «held by another» throws DoctorContractLockUnavailable. */
export async function takeDoctorContractLock(configDir: string, platform: NodeJS.Platform = process.platform,
  loadFlock: () => Promise<FlockLib> = osFlock, listenPipe: PipeListen = defaultPipeListen): Promise<{ release: () => Promise<void> } | null> {
  const ep = doctorContractLockEndpoint(configDir, platform);
  if (ep.kind === 'flock') {
    let lib: FlockLib;
    try { lib = await loadFlock(); }
    catch (error) { throw new DoctorContractLockUnavailable(error instanceof Error ? error.message : String(error)); }
    let fd: number;
    try { fd = openSync(ep.path, constants.O_CREAT | constants.O_RDWR, 0o600); }
    catch (error) { throw new DoctorContractLockUnavailable(`lock file ${ep.path} cannot be opened: ${error instanceof Error ? error.message : String(error)}`); }
    if (lib.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
      const errno = lib.errno(); // read before anything else can touch errno
      closeSync(fd);
      if (flockRefusal(errno) === 'busy') return null;
      throw new DoctorContractLockUnavailable(`flock ${ep.path} failed: ${errnoName(errno)}`);
    }
    return { release: async () => { try { closeSync(fd); } catch { /* closing the fd drops the lock */ } } };
  }
  const server = createServer((sock) => { sock.destroy(); });
  const ok = await new Promise<boolean>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => (pipeRefusal(error.code) === 'busy' ? resolve(false)
      : reject(new DoctorContractLockUnavailable(`pipe ${ep.path} cannot be listened on: ${error.code ?? error.message}`))));
    server.once('listening', () => resolve(true));
    listenPipe(server, ep.path);
  });
  if (!ok) return null;
  server.unref();
  return { release: () => new Promise<void>((resolve) => { server.close(() => resolve()); }) };
}
