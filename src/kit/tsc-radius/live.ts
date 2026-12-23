// TSC-RADIUS live ports — the per-host ledger file (lock file linked in one step · a dead holder's lock is moved aside), /proc/meminfo
// (os.totalmem/freemem where it does not exist), pid liveness. The policy is graphs/policies/tsc-radius.yaml.
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dlopen, FFIType } from 'bun:ffi';
import { freemem, homedir, hostname, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { keptBun, serverBunPolicy } from '../server-bun/index.js';
import { lockStage } from '../../platform/windows-uv-lock.js';
import { acquireSlot, bodyCheckGb, parseTscRadiusPolicy, pickCompiler, releaseSlot, seenSizeGb, slotGb, type Compiler, type SlotCompiler, type HostMemory, type SlotEntry, type SlotKind, type SlotPorts, type TscRadiusPolicy } from './index.js';

export const TSC_RADIUS_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/tsc-radius.yaml');

/**
 * The account's home from the user database (getpwnam via the shell's `~user`, so NSS/OS Login and macOS Directory Services
 * answer too), not $HOME — Bun's os.userInfo().homedir reads $HOME. The ledger and the caches are PER HOST: the remote safe-bun
 * wrapper (A143) runs `ci-typecheck-changed.ts` under a throwaway $HOME, so a $HOME-based path gave every pregate its own empty
 * ledger (no cross-run slot cap) and a cold .d.ts / base / scan cache (a 37–42 s .d.ts emit on every run, 12-04 aws2·gcp4 receipts).
 */
let accountHomeMemo: string | undefined;
function accountHome(): string {
  if (accountHomeMemo === undefined) {
    const r = spawnSync('/bin/sh', ['-c', 'eval echo "~$(id -un)"'], { encoding: 'utf8' });
    const out = r.status === 0 ? r.stdout.trim() : '';
    accountHomeMemo = out.startsWith('/') && existsSync(out) ? out : '';
  }
  return accountHomeMemo;
}

export function hostHome(account: () => string = accountHome): string {
  try { return account() || homedir(); } catch { return homedir(); }
}

export function expandHome(path: string, home: () => string = hostHome): string {
  return path === '~' ? home() : path.startsWith('~/') ? join(home(), path.slice(2)) : path;
}

export function loadTscRadiusPolicy(path = process.env.ELANOUS_TSC_RADIUS_POLICY ?? TSC_RADIUS_POLICY_PATH): TscRadiusPolicy {
  const policy = parseTscRadiusPolicy(readFileSync(path, 'utf8'), file => readFileSync(join(dirname(path), file), 'utf8'));
  // Tests and sims point the ledger / cache at a scratch directory without editing the policy file.
  if (process.env.ELANOUS_TSC_SLOT_DIR) policy.slots.dir = process.env.ELANOUS_TSC_SLOT_DIR;
  if (process.env.ELANOUS_TSC_BASE_CACHE_DIR) policy.baseCache.dir = process.env.ELANOUS_TSC_BASE_CACHE_DIR;
  return policy;
}

/**
 * Available bytes from macOS `vm_stat`: (free + inactive + speculative) × page size (header «page size of N bytes»).
 * Purgeable pages are NOT added: vm_stat reports them as a cross-cutting count that overlaps the active/inactive/speculative
 * queues, so adding them on top double-counts and over-states what the slot gate may admit under memory pressure.
 * null when the page size or the free count cannot be read. Missing inactive/speculative lines count as 0.
 */
export function parseDarwinVmStat(text: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!(pageSize > 0)) return null;
  const pages = (name: string): number | undefined => {
    const m = new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const free = pages('free');
  if (free === undefined) return null;
  return (free + (pages('inactive') ?? 0) + (pages('speculative') ?? 0)) * pageSize;
}

/** The external process boundary: run `/usr/bin/vm_stat` (tests inject a fake). */
export type VmStatRunner = () => { status: number | null; stdout: string };
const runVmStat: VmStatRunner = () => spawnSync('/usr/bin/vm_stat', [], { encoding: 'utf8', timeout: 5000 });

/** vm_stat → parseDarwinVmStat · null when the command fails, throws or prints nothing parsable. */
export function darwinAvailableBytes(run: VmStatRunner = runVmStat): number | null {
  try {
    const r = run();
    return r.status === 0 ? parseDarwinVmStat(r.stdout) : null;
  } catch { return null; }
}

export interface HostMemoryDeps { vmStat?: VmStatRunner; freemem?: () => number; totalmem?: () => number }

/**
 * /proc/meminfo MemAvailable (Linux) · macOS: vm_stat free+inactive+speculative (purgeable excluded — it overlaps those queues)
 * — os.freemem() there excludes the reclaimable inactive pages (mbp 12-06: free ≈6.5 GB beside ≈54 GB inactive), so the
 * land-full gate never admitted and every macOS pregate changed-tsc waited 900 s (TSC-SLOT-DARWIN-FREEMEM) · os.freemem() when
 * vm_stat fails, and on other platforms.
 */
export function hostMemory(meminfo = '/proc/meminfo', platform: NodeJS.Platform = process.platform, deps: HostMemoryDeps = {}): HostMemory {
  try {
    const text = readFileSync(meminfo, 'utf8');
    const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
    const total = kb('MemTotal'); const avail = kb('MemAvailable');
    if (total > 0 && avail >= 0) return { totalGb: total / 1048576, availableGb: avail / 1048576 };
  } catch { /* not Linux */ }
  const darwin = platform === 'darwin' ? darwinAvailableBytes(deps.vmStat) : null;
  return { totalGb: (deps.totalmem ?? totalmem)() / 1073741824, availableGb: (darwin ?? (deps.freemem ?? freemem)()) / 1073741824 };
}

// The remote account may have no world view. Never borrow another host's
// reading or a stale sample. The local reading, including zero, remains a safety ceiling.
export function slotMemory(local: HostMemory, host = hostname().split('.')[0]!, now = Date.now()): HostMemory {
  try {
    const { resourceFacts } = require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js');
    const { loadCapacityPolicy } = require('../resource-facts/capacity.js') as typeof import('../resource-facts/capacity.js');
    const f = resourceFacts({ now: new Date(now) }).hosts.find(h => h.host === host);
    const age = now - Date.parse(f?.loadAt ?? '');
    if (f?.memAvailGb != null && f.memAvailGb >= 0 && age >= 0 && age <= loadCapacityPolicy().maxFactAgeMin * 60_000) {
      return { ...local, availableGb: Math.min(local.availableGb, local.totalGb, f.memAvailGb) };
    }
  } catch { /* isolated worker: local measurement only */ }
  return local;
}

const SEATS_FILE = 'body-seats.json';
/** GiB of each body kind when fleet bodies hold seats in this host's ledger · null = they do not, undefined = HQ never said. HQ says so with each batch it sends, and the
 *  answer stays beside the ledger for whoever starts here without HQ. */
export function hostBodySeats(dir = loadTscRadiusPolicy().slots.dir): Record<string, number> | null | undefined {
  try {
    const said = JSON.parse(readFileSync(join(expandHome(dir), SEATS_FILE), 'utf8')) as Record<string, unknown>;
    const sizes = Object.entries(said).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0);
    return sizes.length ? Object.fromEntries(sizes) : null;
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null; }
}
/** The seat a type check inside a body takes here · null = bodies hold no seats on this host. */
export function hostCheckGb(slots = loadTscRadiusPolicy().slots, memory = hostMemory): number | null {
  const sizes = hostBodySeats(slots.dir);
  return !sizes ? null : bodyCheckGb(sizes, memory(), slots);
}
export function keepHostBodySeats(sizes: Record<string, number> | null, dir = loadTscRadiusPolicy().slots.dir): void {
  const at = expandHome(dir);
  mkdirSync(at, { recursive: true });
  const file = join(at, SEATS_FILE), next = `${file}.${process.pid}`;
  writeFileSync(next, JSON.stringify(sizes ?? {})); renameSync(next, file);
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (cause) { return (cause as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Linux boot id plus process start ticks · elsewhere (macOS check hosts) the process start time from `ps` (TSC-SLOT-LEAK-RECLAIM:
 *  without it a reused PID kept a dead launcher's slot forever) · unavailable identity fails closed (retain slot). */
export function pidIdentity(pid: number): string | undefined {
  if (process.platform !== 'linux') {
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
    const start = r.status === 0 ? (r.stdout ?? '').trim().replace(/\s+/g, ' ') : '';
    return start ? `ps:${start}` : undefined;
  }
  try {
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    const start = end < 0 ? undefined : stat.slice(end + 1).trim().split(/\s+/)[19];
    return boot && start && /^\d+$/.test(start) ? `${boot}:${start}` : undefined;
  } catch { return undefined; }
}

function sleepMs(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/** When a process started, or null when that cannot be read. Elapsed time, not a clock string: `ps` and this process may differ in time zone. */
function startedAt(pid: number): number | null {
  const r = spawnSync('ps', ['-o', 'etime=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec((r.stdout ?? '').trim());
  return r.status === 0 && m ? Date.now() - (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : null;
}

/** `pid identity` in the lock file. A pid alone is what installs before 12-22 write; an empty file is one of those killed mid-write. */
function readLock(lockFile: string): { text: string; pid: number; identity?: string; mtimeMs: number } | null {
  try {
    const mtimeMs = statSync(lockFile).mtimeMs, text = readFileSync(lockFile, 'utf8').trim();
    const m = /^(\d+)(?: (\S.*))?$/.exec(text);
    return { text, pid: m ? Number(m[1]) : 0, identity: m?.[2], mtimeMs };
  } catch { return null; }
}

/** No process can still be inside this lock. Anything unproven counts as held. */
function holderGone(lockFile: string, emptyAfterMs: number): boolean {
  const lock = readLock(lockFile);
  if (!lock) return false;
  if (!(Number.isSafeInteger(lock.pid) && lock.pid > 0)) return Date.now() - lock.mtimeMs > emptyAfterMs;
  if (!pidAlive(lock.pid)) return true;
  // A living pid may be a later process. macOS identities are clock strings, so there the start time is compared instead.
  if (lock.identity && !lock.identity.startsWith('ps:')) { const now = pidIdentity(lock.pid); return !!now && now !== lock.identity; }
  const at = startedAt(lock.pid);
  return at !== null && at > lock.mtimeMs + 5_000;
}

/**
 * TSC-SLOT-DEAD-LOCK (12-22: a holder killed inside the lock stopped type checks on minim5 for 53 min, an empty lock on a spot for 14 h):
 * move a lock whose holder is gone to `<lock>.dead`. The holder is judged and the lock moved under a kernel lock that ends with its
 * process, so breakers run one at a time. Nobody else removes a lock they do not hold, so the file judged is the file moved.
 */
export function breakDeadLock(lockFile: string, emptyAfterMs: number): boolean {
  if (!holderGone(lockFile, emptyAfterMs)) return false;
  const guard = `${lockFile}.recovery`;
  closeSync(openSync(`${guard}.lock`, 'a'));
  const release = lockStage(guard, false);
  if (!release) return false;
  try {
    if (!holderGone(lockFile, emptyAfterMs)) return false;
    renameSync(lockFile, `${lockFile}.dead`);
    return true;
  } catch { return false; }   // released meanwhile
  finally { release(); }
}

let ownLockText: string | undefined;

export function fileSlotPorts(policy: TscRadiusPolicy['slots'], log: (line: string) => void = (line) => console.error(line), strict = false): SlotPorts {
  const dir = expandHome(policy.dir);
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'ledger.json');
  const lockFile = join(dir, 'ledger.lock');
  return {
    now: () => Date.now(),
    alive: pidAlive,
    identity: pidIdentity,
    retainOnOwnerDeath: true,
    memory: () => slotMemory(hostMemory()),
    lock() {
      // Written in full beside the lock, then linked: no reader or crash can meet a lock without its holder.
      const mine = `${lockFile}.${process.pid}`;
      try {
        writeFileSync(mine, ownLockText ??= `${process.pid} ${pidIdentity(process.pid) ?? ''}`.trim());
        linkSync(mine, lockFile);
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
        if (breakDeadLock(lockFile, policy.lockStaleSec * 1000)) log(`TSC_SLOT dead ledger lock moved aside: ${lockFile}.dead`);
        return false;   // the next poll competes for it like everyone else
      } finally { rmSync(mine, { force: true }); }
    },
    unlock() {
      if (readLock(lockFile)?.pid === process.pid) rmSync(lockFile, { force: true });
    },
    lockHolder() {
      const lock = readLock(lockFile);
      return lock && { id: `${lock.text} ${lock.mtimeMs}`, shown: `${lock.text || 'empty'}, ${Math.round((Date.now() - lock.mtimeMs) / 1000)}s old` };
    },
    read() {
      let text: string;
      try { text = readFileSync(ledger, 'utf8'); }
      catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw cause;
      }
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!Array.isArray(parsed) || !parsed.every((e): e is SlotEntry => !!e && typeof e === 'object'
          && typeof e.id === 'string' && e.id.length > 0 && typeof e.owner === 'string'
          && Number.isSafeInteger(e.pid) && e.pid > 0 && typeof e.kind === 'string' && e.kind.length > 0
          && Number.isFinite(e.gb) && e.gb > 0 && Number.isFinite(e.startedAt) && e.startedAt >= 0)) {
          throw new Error('invalid slot ledger');
        }
        return parsed;
      } catch (cause) {
        if (strict) throw cause;
        log('TSC_SLOT ledger unreadable — treated as empty (MemAvailable still guards)');
        return [];
      }
    },
    write(entries) {
      const tmp = `${ledger}.${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(entries)}\n`);
      renameSync(tmp, ledger);
    },
    sleep: sleepMs,
    log,
  };
}

/** Optional dependency injection seam for fake-port live-slot verification tests. */
export interface WithTscSlotDeps { policy?: TscRadiusPolicy; ports?: SlotPorts; reservationGb?: number; largestChildGb?: () => number }

/** The largest any finished child of this process grew, in GB · 0 where the system does not say. */
function largestChildGb(): number {
  try {
    const usage = new Uint8Array(256), mac = process.platform === 'darwin';   // not-policy: larger than struct rusage on every system
    const c = dlopen(mac ? 'libSystem.B.dylib' : 'libc.so.6', { getrusage: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } });
    const rc = c.symbols.getrusage(-1, usage);   // RUSAGE_CHILDREN
    c.close();
    return rc ? 0 : Number(new DataView(usage.buffer).getBigInt64(32, true)) / (mac ? 2 ** 30 : 2 ** 20);   // ru_maxrss: bytes on macOS, KB on Linux
  } catch { return 0; }
}
const sizesFile = (dir: string, kind: SlotKind, compiler: string) => join(expandHome(dir), `size-${compiler}-${kind}.json`);
function sizesSeen(file: string): number[] {
  try { const v = JSON.parse(readFileSync(file, 'utf8')) as unknown; return Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && n > 0) : []; }
  catch { return []; }   // none measured yet: the policy number stands
}
/** Two checks ending together may lose one of the two sizes. The next run brings another. */
function keepSize(file: string, gb: number): void {
  try {
    const next = `${file}.${process.pid}`;
    writeFileSync(next, JSON.stringify([...sizesSeen(file), Math.round(gb * 10) / 10].slice(-20)));   // not-policy: the last twenty runs
    renameSync(next, file);
  } catch { /* a size that cannot be kept never fails the check */ }
}

/**
 * Run `body` holding one `kind` slot of this host's ledger (waits up to wait_sec in the host queue · optional_wait_sec for `optional`,
 * or an explicit wait override in seconds). `ELANOUS_TSC_SLOTS=0` = no ledger (unit tests of callers). Policy, lock and ledger
 * errors refuse admission rather than running unaccounted.
 */
export function withTscSlot<T>(kind: SlotKind, owner: string, body: () => T, log: (line: string) => void = (line) => console.error(line), compiler: SlotCompiler = 'tsc', wait: 'required' | 'optional' | number = 'required', deps: WithTscSlotDeps = {}): T | { refused: string } {
  if (!deps.ports && process.env.ELANOUS_TSC_SLOTS === '0') return body();
  let policy: TscRadiusPolicy;
  let ports: SlotPorts;
  let got: ReturnType<typeof acquireSlot>;
  let sizes = '';
  try {
    policy = deps.policy ?? loadTscRadiusPolicy();
    // Keep the historical diagnostic port behavior; admission must fail closed.
    ports = deps.ports ?? fileSlotPorts(policy.slots, log, true);
    // 12-23: three checks reserved from a table of 12-04 grew to 19, 15 and 15 GB on a 61 GB host, which then only re-read its files from disk.
    const leastGb = slotGb(policy.slots, compiler, kind);
    sizes = sizesFile(policy.slots.dir, kind, compiler);
    const ask = deps.reservationGb ? { gb: deps.reservationGb } : { gb: Math.max(leastGb, Math.ceil(seenSizeGb(sizesSeen(sizes)))), leastGb };
    // optional = the caller has a cheaper path when refused (.d.ts emit → in-place program) — wait only optional_wait_sec (or explicit seconds).
    const waitSec = typeof wait === 'number' ? wait : wait === 'optional' ? policy.slots.optionalWaitSec : policy.slots.waitSec;
    got = acquireSlot(kind, { pid: process.pid, owner, ...ask }, ports, policy.slots, waitSec);
  } catch (cause) {
    const why = `ledger-error: ${String(cause).slice(0, 160)}`;
    log(`TSC_SLOT refused kind=${kind} owner=${owner} reason=${why}`);
    return { refused: why };
  }
  if (!got.ok) return { refused: got.why };
  const largest = deps.largestChildGb ?? largestChildGb, before = largest();
  try { return body(); }
  finally {
    const gb = largest();
    if (gb > before && gb >= 1) keepSize(sizes, gb);   // not-policy: under 1 GB no compiler ran, a cached answer did
    releaseSlot(got.entry, ports, policy.slots);
  }
}

/** The tsgo version installed in `tree` (node_modules/<tsgo_package>/package.json ⊕ its bin) or null. */
export function installedTsgoVersion(tree: string, pkg: string): string | null {
  try {
    const version = (JSON.parse(readFileSync(join(tree, 'node_modules', pkg, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' && existsSync(join(tree, 'node_modules', pkg, 'bin', 'tsgo')) ? version : null;
  } catch { return null; }
}

/** Where the kept Bun versions are. A gate runs with a throwaway $HOME; a test must see only its own. */
export const checkHome = () => process.env.NODE_ENV === 'test' ? homedir() : hostHome();
function bunCheckVersion(home: string): string | null {
  try { const { check } = serverBunPolicy(); return check && existsSync(keptBun(home, check)) ? check : null; } catch { return null; }
}

/** The judge for `tree` and the script to run with this process's runtime (the .bin shims want `node` on PATH). */
export function resolveCompiler(tree: string, policy: TscRadiusPolicy, home = checkHome()): { compiler: Compiler; script: string } {
  const compiler = pickCompiler(installedTsgoVersion(tree, policy.compiler.tsgoPackage), policy.compiler);
  // Its version names the cached base too: two checkers word the same error differently. It judges only beside an installed tsgo, never alone.
  const bun = compiler.name === 'tsgo' ? bunCheckVersion(home) : null;
  if (bun) return { compiler: { name: 'tsgo', version: `bun-${bun}` }, script: join(import.meta.dir, 'bun-check.ts') };
  return { compiler, script: compiler.name === 'tsgo' ? join(tree, 'node_modules', policy.compiler.tsgoPackage, 'bin', 'tsgo') : join(tree, 'node_modules/typescript/bin/tsc') };
}
