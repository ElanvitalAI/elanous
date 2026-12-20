// SEAT-TUI-SINGLETON-PASSIVE (P0 · 12-06) — exactly one eln TUI drives a seat.
// S: 12-06 11:22 KST a person ran bare `elanous` in ~/elanous-hq/seats/OP. It resolved seat=OP from the folder, read the
//    OP autopilot state file (AUTO) and started the resource steward next to the real eln OP (els pane pfa69b181 · pid
//    86750): the same pregate requests for six PR heads went out twice (04:19Z · 04:21Z). Nothing told the second TUI that
//    the seat was already driven — `inbox.alive` is a last-writer-wins beat, not an exclusive claim.
// A: one lease file per seat (`<seat-state>/<SEAT>/drive.lease`) taken under a lock directory at TUI boot.
//      owner   — no lease, a stale lease (pid gone · process start changed · beat older than live_seconds), this very
//                process (execve restart keeps the pid), or a successor (same els pane nonce · the parent that spawned us).
//      passive — a live holder that is not us. The TUI then marks its own env (ELANOUS_SEAT_PASSIVE) so the one seat
//                identity door (seat-identity.ts) answers «not a seat»: no seat mail, no seat loops, no steward, no
//                autopilot. A person still talks to it; `/seat takeover` takes the lease (force = even from a live holder).
//    The owner rewrites its beat every beat_seconds; a beat that finds another holder reports «lost» and the TUI
//    restarts into boot, where it comes back passive.
// 세 얼굴: 관측 = debug.log('seat.drive', owner|passive|lost|takeover|release) · 판단 근거 = the holder row and the
//    liveness rule above (graphs/policies/seat-drive.yaml) · 수복과 인계 = a stale holder is replaced at the next boot or
//    by `/seat takeover`; a lock leftover older than lock_stale_seconds is broken.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const SEAT_PASSIVE_ENV = 'ELANOUS_SEAT_PASSIVE';

export interface SeatDrivePolicy {
  readonly beatMs: number;
  readonly liveMs: number;
  readonly lockStaleMs: number;
  readonly lockWaitMs: number;
}

const POLICY_PATH = join(import.meta.dir, '..', '..', 'graphs', 'policies', 'seat-drive.yaml');
const clampNum = (raw: unknown, field: string, min: number, max: number): number => {
  const n = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(n)) throw new Error(`seat-drive policy: ${field} must be a number`);
  return Math.min(max, Math.max(min, n));
};

/** graphs/policies/seat-drive.yaml → milliseconds (clamped). Throws when the file or a field is missing. */
export function readSeatDrivePolicy(path: string = POLICY_PATH): SeatDrivePolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object') throw new Error(`seat-drive policy: not a mapping (${path})`);
  const beatMs = clampNum(doc.beat_seconds, 'beat_seconds', 1, 300) * 1000;
  return {
    beatMs,
    liveMs: Math.max(beatMs * 2, clampNum(doc.live_seconds, 'live_seconds', 2, 3600) * 1000),
    lockStaleMs: clampNum(doc.lock_stale_seconds, 'lock_stale_seconds', 1, 600) * 1000,
    lockWaitMs: clampNum(doc.lock_wait_ms, 'lock_wait_ms', 0, 60_000),
  };
}

/** Who holds (or wants) a seat: process identity ⊕ the els pane nonce that survives a relaunch of the same pane. */
export interface SeatDriver {
  readonly pid: number;
  /** Process birth stamp (darwin proc_pidinfo) — guards pid reuse; null where unknown. */
  readonly start: string | null;
  readonly host: string;
  /** ELANOUS_ELS_PANE — the pane this TUI runs in; null outside els. */
  readonly nonce: string | null;
  readonly ppid?: number;
  readonly workspace?: string | null;
  /** This process is a TUI self-restart (ELANOUS_TUI_RESTART_GEN ≥ 1) — only then may a parent pid hand the seat over. */
  readonly restarted?: boolean;
  /** A nested eln (ELANOUS_NEST_DEPTH ≥ 1) inherits its parent's ELANOUS_ELS_PANE: its pane nonce proves nothing. */
  readonly nested?: boolean;
}

export interface SeatDriveHolder extends SeatDriver {
  readonly seat: string;
  readonly acquiredAt: string;
  readonly beatAt: string;
  readonly how: SeatDriveTake;
  /** 'inbox' = synthesized from an older build's inbox.alive beat — that driver cannot see a lease, so it is never forced. */
  readonly source?: 'lease' | 'inbox';
}

export type SeatDriveTake = 'fresh' | 'stale' | 'self' | 'successor' | 'forced';
export type SeatDriveDecision =
  | { readonly mode: 'owner'; readonly seat: string; readonly took: SeatDriveTake; readonly holder: SeatDriveHolder; readonly previous: SeatDriveHolder | null }
  | { readonly mode: 'passive'; readonly seat: string; readonly reason: 'live-holder' | 'lock-busy' | 'old-build-holder' | 'decide-failed'; readonly holder: SeatDriveHolder | null };

export interface SeatDriveDeps {
  /** Seat-state root (default resolveSeatStateRoot()). */
  readonly root?: string;
  readonly now?: () => number;
  readonly policy?: SeatDrivePolicy;
  /** Is this pid alive on this host, and (when given) is it still the process born at `start`? */
  readonly processAlive?: (pid: number, start: string | null) => boolean;
  readonly sleep?: (ms: number) => void;
}

const SEAT_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;

function defaultRoot(): string {
  const { resolveSeatStateRoot } = require('../loops/msg-wake.js') as typeof import('../loops/msg-wake.js');
  return resolveSeatStateRoot();
}

export function seatDriveLeasePath(root: string, seat: string): string { return join(root, seat, 'drive.lease'); }

/** Darwin start stamps via the els peer helper; elsewhere only kill(pid, 0). */
export function defaultProcessAlive(pid: number, start: string | null): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false; }
  if (!start) return true;
  try {
    const { processStartStamp } = require('../els/peer-seat.js') as typeof import('../els/peer-seat.js');
    const now = processStartStamp(pid);
    return now === undefined ? true : now === start; // unknown stamp = trust the pid answer
  } catch { return true; }
}

/** This process as a seat driver. */
export function currentSeatDriver(env: NodeJS.ProcessEnv = process.env): SeatDriver {
  let start: string | null = null;
  try { start = (require('../els/peer-seat.js') as typeof import('../els/peer-seat.js')).processStartStamp(process.pid) ?? null; } catch { /* unknown */ }
  return { pid: process.pid, start, host: hostname(), nonce: env.ELANOUS_ELS_PANE?.trim() || null, ppid: process.ppid,
    workspace: env.ELANOUS_ELS_WS?.trim() || null, restarted: (Number.parseInt(env.ELANOUS_TUI_RESTART_GEN ?? '0', 10) || 0) > 0,
    nested: (Number.parseInt(env.ELANOUS_NEST_DEPTH ?? '0', 10) || 0) > 0 };
}

export function readSeatDriveHolder(path: string): SeatDriveHolder | null {
  try {
    const row = JSON.parse(readFileSync(path, 'utf8')) as Partial<SeatDriveHolder>;
    if (!row || typeof row.seat !== 'string' || !Number.isSafeInteger(row.pid) || typeof row.host !== 'string' || typeof row.beatAt !== 'string') return null;
    return { seat: row.seat, pid: row.pid!, start: typeof row.start === 'string' ? row.start : null, host: row.host,
      nonce: typeof row.nonce === 'string' && row.nonce ? row.nonce : null, ...(Number.isSafeInteger(row.ppid) ? { ppid: row.ppid! } : {}),
      workspace: typeof row.workspace === 'string' ? row.workspace : null,
      acquiredAt: typeof row.acquiredAt === 'string' ? row.acquiredAt : row.beatAt, beatAt: row.beatAt, how: (row.how ?? 'fresh') as SeatDriveTake };
  } catch { return null; }
}

/** Same process (execve restarts keep pid and birth stamp). */
export function isSameDriver(holder: SeatDriver, me: SeatDriver): boolean {
  return holder.host === me.host && holder.pid === me.pid && (!holder.start || !me.start || holder.start === me.start);
}

/** The next life of the holder: the same els pane relaunched, or a self-restart child its waiting parent spawned.
 *  (A nested eln the owner merely spawned is NOT a successor — it has no restart generation.) */
export function isSuccessor(holder: SeatDriver, me: SeatDriver): boolean {
  if (holder.host !== me.host) return false;
  if (me.nested) return false;
  if (holder.nonce && me.nonce && holder.nonce === me.nonce) return true;
  return me.restarted === true && me.ppid !== undefined && holder.pid === me.ppid;
}

export function holderLive(holder: SeatDriveHolder, me: SeatDriver, now: number, policy: SeatDrivePolicy,
  processAlive: (pid: number, start: string | null) => boolean = defaultProcessAlive): boolean {
  // An older-build driver (inbox.alive only) cannot learn it lost the seat: on this host only its process death frees it.
  if (holder.source === 'inbox' && holder.host === me.host) return processAlive(holder.pid, null);
  const beat = Date.parse(holder.beatAt);
  if (!Number.isFinite(beat) || now - beat > policy.liveMs) return false;
  if (holder.host !== me.host) return true; // another host: only its beat speaks
  return processAlive(holder.pid, holder.start);
}

function writeAtomic(path: string, row: SeatDriveHolder): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, path);
}

const defaultSleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Run `fn` under `<lease>.lock` (mkdir is atomic). Returns undefined when the lock could not be taken in time. */
function withLock<T>(path: string, policy: SeatDrivePolicy, now: () => number, sleep: (ms: number) => void, fn: (stillMine: () => boolean) => T): T | undefined {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  const deadline = now() + policy.lockWaitMs;
  // The lock directory carries its owner's token: a stale sweep moves it aside atomically (rename), and a holder that
  // resumes after being swept never removes the next owner's lock (it removes only a lock holding its own token).
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const tokenFile = join(lock, 'owner');
  for (;;) {
    try { mkdirSync(lock); writeFileSync(tokenFile, token, { encoding: 'utf8', mode: 0o600 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (now() - statSync(lock).mtimeMs > policy.lockStaleMs) {
          const aside = `${lock}.stale-${token}`;
          renameSync(lock, aside); // only one sweeper wins the rename
          rmSync(aside, { recursive: true, force: true });
          continue;
        }
      } catch { continue; }
      if (now() >= deadline) return undefined;
      sleep(20);
    }
  }
  const stillMine = (): boolean => { try { return readFileSync(tokenFile, 'utf8') === token; } catch { return false; } };
  try { return fn(stillMine); }
  finally {
    if (stillMine()) { try { rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ } }
  }
}

function resolved(deps: SeatDriveDeps) {
  return { root: deps.root ?? defaultRoot(), now: deps.now ?? Date.now, policy: deps.policy ?? readSeatDrivePolicy(),
    alive: deps.processAlive ?? defaultProcessAlive, sleep: deps.sleep ?? defaultSleep };
}

/** The seat's §2b inbox beat (`inbox.alive` — loops/inbox-liveness.ts) as a lease-less holder, or null. */
export function inboxBeatHolder(root: string, seat: string): SeatDriveHolder | null {
  try {
    const row = JSON.parse(readFileSync(join(root, seat, 'inbox.alive'), 'utf8')) as { pid?: unknown; host?: unknown; beatAt?: unknown; startedAt?: unknown };
    if (!Number.isSafeInteger(row.pid) || typeof row.host !== 'string' || typeof row.beatAt !== 'string') return null;
    return { seat, pid: row.pid as number, start: null, host: row.host, nonce: null, workspace: null,
      acquiredAt: typeof row.startedAt === 'string' ? row.startedAt : row.beatAt, beatAt: row.beatAt, how: 'fresh', source: 'inbox' };
  } catch { return null; }
}

/** Boot decision for one seat: become its owner, or start passive. `force` = takeover from a live holder (a person's command). */
export function acquireSeatDrive(seat: string, me: SeatDriver, deps: SeatDriveDeps = {}, opts: { force?: boolean } = {}): SeatDriveDecision {
  if (!SEAT_RE.test(seat)) throw new Error(`seat-drive: invalid seat ${seat}`);
  const { root, now, policy, alive, sleep } = resolved(deps);
  const path = seatDriveLeasePath(root, seat);
  const out = withLock(path, policy, now, sleep, (stillMine): SeatDriveDecision => {
    // Mixed builds: a driver on an older build writes no lease, only its §2b inbox beat — read it as the holder.
    const previous = existsSync(path) ? readSeatDriveHolder(path) : inboxBeatHolder(root, seat);
    const at = new Date(now()).toISOString();
    let took: SeatDriveTake;
    if (!previous) took = 'fresh';
    else if (isSameDriver(previous, me)) took = 'self';
    else if (isSuccessor(previous, me)) took = 'successor';
    else if (!holderLive(previous, me, now(), policy, alive)) took = 'stale';
    else if (opts.force && previous.source !== 'inbox') took = 'forced';
    else return { mode: 'passive', seat, reason: previous.source === 'inbox' ? 'old-build-holder' : 'live-holder', holder: previous };
    const holder: SeatDriveHolder = { seat, ...me, acquiredAt: took === 'self' && previous ? previous.acquiredAt : at, beatAt: at, how: took, source: 'lease' };
    if (!stillMine()) return { mode: 'passive', seat, reason: 'lock-busy', holder: previous }; // swept while paused: never write
    writeAtomic(path, holder);
    return { mode: 'owner', seat, took, holder, previous };
  });
  return out ?? { mode: 'passive', seat, reason: 'lock-busy', holder: existsSync(path) ? readSeatDriveHolder(path) : null };
}

export type SeatDriveBeat = { readonly kind: 'kept' } | { readonly kind: 'unconfirmed' } | { readonly kind: 'lost'; readonly holder: SeatDriveHolder | null };

/** One owner beat: rewrite beatAt while the lease is still ours; otherwise report who has it. */
export function beatSeatDrive(seat: string, me: SeatDriver, deps: SeatDriveDeps = {}): SeatDriveBeat {
  const { root, now, policy, sleep } = resolved(deps);
  const path = seatDriveLeasePath(root, seat);
  const out = withLock(path, policy, now, sleep, (stillMine): SeatDriveBeat => {
    const current = readSeatDriveHolder(path);
    if (!current || !isSameDriver(current, me)) return { kind: 'lost', holder: current };
    if (!stillMine()) return { kind: 'unconfirmed' };
    writeAtomic(path, { ...current, beatAt: new Date(now()).toISOString() });
    return { kind: 'kept' };
  });
  return out ?? { kind: 'unconfirmed' }; // lock busy this beat: the beat loop decides how long that may last
}

/** Owner exit: remove the lease only when it is still ours. */
export function releaseSeatDrive(seat: string, me: SeatDriver, deps: SeatDriveDeps = {}): boolean {
  const { root, now, policy, sleep } = resolved(deps);
  const path = seatDriveLeasePath(root, seat);
  return withLock(path, policy, now, sleep, () => {
    const current = readSeatDriveHolder(path);
    if (!current || !isSameDriver(current, me)) return false;
    unlinkSync(path);
    return true;
  }) ?? false;
}

/** The owner's beat loop. `onLost` fires once when another driver holds the lease. */
export function startSeatDriveBeat(seat: string, me: SeatDriver, onLost: (holder: SeatDriveHolder | null) => void, deps: SeatDriveDeps = {}): { stop(): void } {
  const policy = deps.policy ?? readSeatDrivePolicy();
  const now = deps.now ?? Date.now;
  let stopped = false;
  let confirmedAt = now();
  // A beat that cannot confirm ownership (I/O error · lock contention) is tolerated only until another TUI could judge this
  // lease stale (live_seconds minus one beat) — then this TUI stops driving as if it had lost the lease.
  const graceMs = Math.max(policy.beatMs, policy.liveMs - policy.beatMs);
  const lose = (holder: SeatDriveHolder | null): void => { stopped = true; clearInterval(timer); onLost(holder); };
  const timer = setInterval(() => {
    if (stopped) return;
    // A late timer (event loop blocked) checks its deadline first: past it, another TUI may already hold the seat.
    if (now() - confirmedAt > graceMs) { lose(null); return; }
    let beat: SeatDriveBeat;
    try { beat = beatSeatDrive(seat, me, { ...deps, policy }); } catch { beat = { kind: 'unconfirmed' }; }
    if (beat.kind === 'lost') { lose(beat.holder); return; }
    if (beat.kind === 'kept') { confirmedAt = now(); return; }
    if (now() - confirmedAt > graceMs) lose(null);
  }, policy.beatMs);
  (timer as { unref?: () => void }).unref?.();
  return { stop: () => { stopped = true; clearInterval(timer); } };
}

/** The one-line passive banner (user-facing · English). */
export function seatPassiveBanner(seat: string, holder: SeatDriveHolder | null): string {
  const who = holder
    ? `${holder.nonce ? `els pane ${holder.nonce}` : 'another TUI'}${holder.workspace ? ` in ${holder.workspace}` : ''} (pid ${holder.pid}${holder.host ? ` on ${holder.host}` : ''})`
    : 'another TUI';
  return `⏸ Seat ${seat} is already driven by ${who} — this tab is passive (read-only: no autopilot, loops or seat mail). /seat takeover once that tab is gone · /seat takeover force to take it now`;
}

export function passiveIdleMs(path = POLICY_PATH): number {
  return clampNum(parseYaml(readFileSync(path, 'utf8')).passive_idle_minutes, 'passive_idle_minutes', 1, 1440) * 60_000;
}

// The origin checks its own lease. Federation host aliases need not match the OS hostname.
export function drivePane(seat: unknown, deps: SeatDriveDeps = {}): string | undefined {
  if (typeof seat !== 'string' || !SEAT_RE.test(seat)) return;
  try {
    const h = readSeatDriveHolder(seatDriveLeasePath(deps.root ?? defaultRoot(), seat));
    if (h?.nonce && h.host === hostname() && holderLive(h, h, (deps.now ?? Date.now)(),
      deps.policy ?? (listingPolicy ??= readSeatDrivePolicy()), deps.processAlive)) return h.nonce;
  } catch { /* unknown is not a positive holder assertion */ }
}
let listingPolicy: SeatDrivePolicy | undefined;

type Tab = { seat?: unknown; state?: unknown; address?: unknown; driveHolder?: unknown; reach?: unknown; kind?: unknown };
export function heldHand(seat: string, rows: readonly Tab[] | null, remoteOnly = false): string | undefined {
  const live = rows?.filter(p => p.seat === seat && p.state !== 'exited' && p.address && (!remoteOnly || p.reach === 'up'));
  const holder = live?.find(p => p.driveHolder === true) ?? live?.find(p => p.driveHolder === undefined && p.kind !== 'shell');
  if (holder) return `Seat ${seat} is already running at ${holder.address}`;
}
