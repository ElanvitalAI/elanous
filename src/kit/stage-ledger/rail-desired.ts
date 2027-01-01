// RAIL-PIN-DESIRED-SHA (0.4.5 P1 OP) — exact DESIRED.json SHA pinning, concurrent rail lock,
// fail-closed DESIRED.prev.json backup & rollback, and uniform SHA+env delivery to all hosts (including local).
//
// Addresses JUD/OP/TC-H-CC-4 defects:
//   1. Every host (local AND remote) checks out & verifies the exact pinned 40-hex SHA from DESIRED.json
//      (never re-resolving origin/main independently per host).
//   2. Atomic O_EXCL rail lock prevents concurrent rail runs from racing on DESIRED.json / DESIRED.prev.json.
//   3. Atomic unique-temp + fsync + rename for both DESIRED.prev.json and DESIRED.json; backup failure fails
//      closed with DESIRED.json byte-for-byte untouched.
//   4. Monotonic generation (`gen`) + explicit `rollbackDesiredSha` restoring DESIRED.prev.json cleanly.
import { isPidAlive } from '../../process/pid-liveness.js';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { checkIncidentFreeze } from '../../ops/incident-mode.js';
import { liveStateRoot } from './rail-live.js';

export const DESIRED_FILENAME = 'DESIRED.json';
export const DESIRED_PREV_FILENAME = 'DESIRED.prev.json';
export const RAIL_LOCK_FILENAME = '.rail-now.lock';
const SHA_RE = /^[0-9a-f]{40}$/i;
const defaultRailLockStaleMs = 30 * 60_000; // 출처: rail-now remote install budget (800s) + margin; stale lock older than 30 min indicates crashed run.

export interface DesiredRecord {
  readonly sha: string;
  readonly gen: number;
  readonly prevSha: string | null;
  readonly startedAt: string;
  readonly by: string;
  readonly hosts: string;
  readonly rolledBackFrom?: string;
}

export interface RailFsOps {
  writeAtomic(targetPath: string, content: string): void;
}

export function isValidCommitSha(value: unknown): value is string {
  return typeof value === 'string' && SHA_RE.test(value.trim());
}

export function normalizeCommitSha(value: string): string {
  return value.trim().toLowerCase();
}

export function defaultAtomicWrite(targetPath: string, content: string): void {
  const dir = join(targetPath, '..');
  mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeSync(fd, content, 0, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, targetPath);
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function readDesiredRecord(filePath: string): DesiredRecord | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (!isValidCommitSha(raw.sha)) return null;
    const gen = typeof raw.gen === 'number' && Number.isInteger(raw.gen) && raw.gen >= 1 ? raw.gen : 1;
    const prevSha = isValidCommitSha(raw.prevSha) ? normalizeCommitSha(raw.prevSha) : null;
    const rolledBackFrom = isValidCommitSha(raw.rolledBackFrom) ? normalizeCommitSha(raw.rolledBackFrom) : undefined;
    return {
      sha: normalizeCommitSha(raw.sha),
      gen,
      prevSha,
      startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
      by: typeof raw.by === 'string' ? raw.by : 'unknown',
      hosts: typeof raw.hosts === 'string' ? raw.hosts : 'all',
      ...(rolledBackFrom ? { rolledBackFrom } : {}),
    };
  } catch {
    return null;
  }
}

export type RailLockAcquireResult =
  | { readonly ok: true; readonly lockPath: string; release(): void }
  | { readonly ok: false; readonly reason: 'rail-locked'; readonly holder: string };

/** Atomic O_EXCL lock preventing concurrent rail runs. Reclaim a dead owner immediately or an expired lease. */
export function acquireRailLock(
  railDir: string,
  holder: string,
  now: Date = new Date(),
  staleMs: number = defaultRailLockStaleMs,
): RailLockAcquireResult {
  mkdirSync(railDir, { recursive: true });
  const lockPath = join(railDir, RAIL_LOCK_FILENAME);
  if (existsSync(lockPath)) {
    try {
      const original = statSync(lockPath);
      let lockAtMs = original.mtimeMs;
      let dead = false;
      try {
        const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as { at?: unknown; pid?: number };
        if (typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0) {
          dead = !isPidAlive(parsed.pid);
        }
        if (typeof parsed.at === 'string') {
          const parsedMs = Date.parse(parsed.at);
          if (Number.isFinite(parsedMs)) lockAtMs = parsedMs;
        }
      } catch { /* fallback to mtimeMs */ }
      const ageMs = now.getTime() - lockAtMs;
      if ((dead || ageMs > staleMs) && statSync(lockPath).ino === original.ino) unlinkSync(lockPath);
    } catch { /* raced */ }
  }
  try {
    const fd = openSync(lockPath, 'wx', 0o600);
    writeSync(fd, `${JSON.stringify({ pid: process.pid, holder, at: now.toISOString() })}\n`, 0, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    let released = false;
    return {
      ok: true,
      lockPath,
      release: () => {
        if (released) return;
        released = true;
        try { unlinkSync(lockPath); } catch { /* already removed */ }
      },
    };
  } catch {
    let existingHolder = 'unknown';
    try {
      const parsed = JSON.parse(readFileSync(lockPath, 'utf8')) as { holder?: unknown };
      if (typeof parsed.holder === 'string') existingHolder = parsed.holder;
    } catch { /* ignore */ }
    return { ok: false, reason: 'rail-locked', holder: existingHolder };
  }
}

export interface PinDesiredShaOpts {
  readonly railDir: string;
  readonly sha: string;
  readonly by: string;
  readonly hosts?: string;
  readonly expectedPrevGen?: number;
  readonly now?: Date;
  readonly staleMs?: number;
  /** Caller already holds the rail lock (used internally by dispatchPinnedRail). */
  readonly lockHeld?: boolean;
  /** Instance state root checked for active incident rail freeze (defaults to liveStateRoot()). */
  readonly stateRoot?: string;
  /** Optional cell id exempting an emergency repair rollout from an active incident rail freeze. */
  readonly emergencyRepairCell?: string;
  readonly fsOps?: RailFsOps;
}

export type PinDesiredShaResult =
  | { readonly ok: true; readonly record: DesiredRecord; readonly prevRecord: DesiredRecord | null }
  | { readonly ok: false; readonly reason: string; readonly holder?: string };

function railFreezeReason(stateRoot?: string, emergencyRepairCell?: string): string | null {
  const root = stateRoot ?? liveStateRoot();
  const freeze = checkIncidentFreeze(root, 'rail', emergencyRepairCell ? { emergencyRepairCell } : {});
  if (!freeze.frozen) return null;
  return `incident-frozen: ${freeze.incidentId ?? 'active'} (commander ${freeze.commander ?? 'OP'})`;
}

/**
 * Atomically back up DESIRED.json -> DESIRED.prev.json (fail-closed) and write the new pinned DESIRED.json.
 * If DESIRED.prev.json backup fails, DESIRED.json is left byte-for-byte untouched.
 */
export function pinDesiredSha(opts: PinDesiredShaOpts): PinDesiredShaResult {
  if (!isValidCommitSha(opts.sha)) return { ok: false, reason: 'invalid-sha' };
  const actor = opts.by.trim();
  if (!actor) return { ok: false, reason: 'missing-actor' };
  const frozen = railFreezeReason(opts.stateRoot, opts.emergencyRepairCell);
  if (frozen) return { ok: false, reason: frozen };
  const now = opts.now ?? new Date();
  const writeAtomic = opts.fsOps?.writeAtomic ?? defaultAtomicWrite;

  let lock: Extract<RailLockAcquireResult, { ok: true }> | null = null;
  if (!opts.lockHeld) {
    const acquired = acquireRailLock(opts.railDir, `pin:${actor}`, now, opts.staleMs);
    if (!acquired.ok) return { ok: false, reason: acquired.reason, holder: acquired.holder };
    lock = acquired;
  }

  try {
    const desiredPath = join(opts.railDir, DESIRED_FILENAME);
    const prevPath = join(opts.railDir, DESIRED_PREV_FILENAME);
    const currentRaw = existsSync(desiredPath) ? readFileSync(desiredPath, 'utf8') : null;
    const current = readDesiredRecord(desiredPath);

    if (opts.expectedPrevGen !== undefined && current && current.gen !== opts.expectedPrevGen) {
      return { ok: false, reason: `generation-mismatch: expected ${opts.expectedPrevGen}, got ${current.gen}` };
    }

    // Fail-closed backup of existing DESIRED.json -> DESIRED.prev.json BEFORE touching DESIRED.json
    if (currentRaw !== null) {
      try {
        writeAtomic(prevPath, currentRaw);
      } catch (err) {
        return {
          ok: false,
          reason: `prev-backup-failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const nextRecord: DesiredRecord = {
      sha: normalizeCommitSha(opts.sha),
      gen: (current?.gen ?? 0) + 1,
      prevSha: current?.sha ?? null,
      startedAt: now.toISOString(),
      by: actor,
      hosts: opts.hosts?.trim() || 'all',
    };

    try {
      writeAtomic(desiredPath, `${JSON.stringify(nextRecord)}\n`);
    } catch (err) {
      return {
        ok: false,
        reason: `desired-write-failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    return { ok: true, record: nextRecord, prevRecord: current };
  } finally {
    lock?.release();
  }
}

export interface RollbackDesiredShaOpts {
  readonly railDir: string;
  readonly by: string;
  readonly now?: Date;
  readonly staleMs?: number;
  readonly lockHeld?: boolean;
  readonly fsOps?: RailFsOps;
  /** The server stopped the install, not the commit: the same commit may be asked for again. */
  readonly mayTryAgain?: boolean;
}

export type RollbackDesiredShaResult =
  | { readonly ok: true; readonly rolledBackTo: string; readonly rolledBackFrom: string | null; readonly record: DesiredRecord }
  | { readonly ok: false; readonly reason: string; readonly holder?: string };

/** Atomically restore DESIRED.json to the validated SHA stored in DESIRED.prev.json. */
export function rollbackDesiredSha(opts: RollbackDesiredShaOpts): RollbackDesiredShaResult {
  const actor = opts.by.trim();
  if (!actor) return { ok: false, reason: 'missing-actor' };
  const now = opts.now ?? new Date();
  const writeAtomic = opts.fsOps?.writeAtomic ?? defaultAtomicWrite;

  let lock: Extract<RailLockAcquireResult, { ok: true }> | null = null;
  if (!opts.lockHeld) {
    const acquired = acquireRailLock(opts.railDir, `rollback:${actor}`, now, opts.staleMs);
    if (!acquired.ok) return { ok: false, reason: acquired.reason, holder: acquired.holder };
    lock = acquired;
  }

  try {
    const desiredPath = join(opts.railDir, DESIRED_FILENAME);
    const prevPath = join(opts.railDir, DESIRED_PREV_FILENAME);
    if (!existsSync(prevPath)) return { ok: false, reason: 'prev-missing' };
    const prev = readDesiredRecord(prevPath);
    if (!prev) return { ok: false, reason: 'prev-invalid' };
    const current = readDesiredRecord(desiredPath);

    const restored: DesiredRecord = {
      sha: prev.sha,
      gen: Math.max(current?.gen ?? 0, prev.gen) + 1,
      prevSha: prev.prevSha,
      startedAt: now.toISOString(),
      by: actor,
      hosts: prev.hosts,
      ...(current?.sha && !opts.mayTryAgain ? { rolledBackFrom: current.sha } : {}),
    };

    try {
      writeAtomic(desiredPath, `${JSON.stringify(restored)}\n`);
    } catch (err) {
      return {
        ok: false,
        reason: `rollback-write-failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    return {
      ok: true,
      rolledBackTo: prev.sha,
      rolledBackFrom: current?.sha ?? null,
      record: restored,
    };
  } finally {
    lock?.release();
  }
}

export interface BuiltScreenPool {
  offer(host: string): void;
  decline(host: string): void;
  reject(host: string): void;
  nextOffer(): Promise<string | null>;
}

export interface HostInstallCall {
  readonly host: string;
  readonly sha: string;
  readonly env: Readonly<Record<string, string>>;
  readonly screenPool?: BuiltScreenPool;
  /** Install without restarting services on a reserved host. */
  readonly preserveServices?: boolean;
}

export interface HostInstallOutcome {
  readonly ok: boolean;
  readonly installedSha: string | null;
  readonly detail?: string;
}

export interface DispatchPinnedRailOpts {
  readonly railDir: string;
  readonly hosts: readonly string[];
  readonly by: string;
  /** Optional new SHA to pin first; if omitted, uses existing DESIRED.json SHA directly. */
  readonly targetSha?: string;
  /** Optional guard: abort if DESIRED.json SHA changed from this expected SHA. */
  readonly expectedSha?: string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly rollbackOnFailure?: boolean;
  readonly now?: Date;
  readonly staleMs?: number;
  readonly stateRoot?: string;
  readonly emergencyRepairCell?: string;
  readonly fsOps?: RailFsOps;
  readonly installHost: (call: HostInstallCall) => Promise<HostInstallOutcome> | HostInstallOutcome;
}

export interface HostDispatchResult {
  readonly host: string;
  readonly ok: boolean;
  readonly expectedSha: string;
  readonly installedSha: string | null;
  readonly reason?: string;
}

export interface DispatchPinnedRailResult {
  readonly ok: boolean;
  readonly pinnedSha: string | null;
  readonly reason?: string;
  readonly holder?: string;
  readonly results: readonly HostDispatchResult[];
  readonly rolledBackTo?: string | null;
}

/**
 * Single-flight rail dispatch: holds the rail lock across pin -> per-host exact-SHA delivery (local + remote)
 * -> installed-SHA verification -> optional automatic rollback to DESIRED.prev.json on failure.
 */
export async function dispatchPinnedRail(opts: DispatchPinnedRailOpts): Promise<DispatchPinnedRailResult> {
  const actor = opts.by.trim();
  if (!actor) return { ok: false, pinnedSha: null, reason: 'missing-actor', results: [] };
  if (!opts.hosts.length) return { ok: false, pinnedSha: null, reason: 'no-hosts', results: [] };
  const frozen = railFreezeReason(opts.stateRoot, opts.emergencyRepairCell);
  if (frozen) return { ok: false, pinnedSha: null, reason: frozen, results: [] };
  const now = opts.now ?? new Date();

  const lock = acquireRailLock(opts.railDir, `rail:${actor}`, now, opts.staleMs);
  if (!lock.ok) {
    return { ok: false, pinnedSha: null, reason: lock.reason, holder: lock.holder, results: [] };
  }

  try {
    let pinnedSha: string;
    if (opts.targetSha !== undefined) {
      if (readDesiredRecord(join(opts.railDir, DESIRED_FILENAME))?.rolledBackFrom === normalizeCommitSha(opts.targetSha)) {
        return { ok: false, pinnedSha: null, reason: 'rolled-back-sha', results: [] };
      }
      const pinned = pinDesiredSha({
        railDir: opts.railDir,
        sha: opts.targetSha,
        by: actor,
        hosts: opts.hosts.join(' '),
        now,
        lockHeld: true,
        ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
        ...(opts.emergencyRepairCell ? { emergencyRepairCell: opts.emergencyRepairCell } : {}),
        ...(opts.fsOps ? { fsOps: opts.fsOps } : {}),
      });
      if (!pinned.ok) return { ok: false, pinnedSha: null, reason: pinned.reason, results: [] };
      pinnedSha = pinned.record.sha;
    } else {
      const current = readDesiredRecord(join(opts.railDir, DESIRED_FILENAME));
      if (!current) return { ok: false, pinnedSha: null, reason: 'desired-missing-or-invalid', results: [] };
      pinnedSha = current.sha;
    }

    if (opts.expectedSha !== undefined) {
      if (!isValidCommitSha(opts.expectedSha) || normalizeCommitSha(opts.expectedSha) !== pinnedSha) {
        return { ok: false, pinnedSha, reason: 'desired-changed', results: [] };
      }
    }

    const cleanBaseEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.baseEnv ?? {})) {
      if (typeof v === 'string') cleanBaseEnv[k] = v;
    }

    const results: HostDispatchResult[] = [];
    for (const host of opts.hosts) {
      const env: Record<string, string> = {
        ...cleanBaseEnv,
        RAIL_SHA: pinnedSha,
        RAIL_EXPECTED_SHA: pinnedSha,
        RAIL_USE_DESIRED: '1',
        ELANOUS_ACTOR: actor,
        ELANOUS_WHY: `rail-now:${host}`,
      };
      const out = await opts.installHost({ host, sha: pinnedSha, env });
      const gotSha = isValidCommitSha(out.installedSha) ? normalizeCommitSha(out.installedSha) : null;
      if (!out.ok) {
        results.push({ host, ok: false, expectedSha: pinnedSha, installedSha: gotSha, reason: out.detail ?? 'install-failed' });
      } else if (gotSha !== pinnedSha) {
        results.push({ host, ok: false, expectedSha: pinnedSha, installedSha: gotSha, reason: `sha-mismatch: expected ${pinnedSha}, got ${gotSha ?? 'none'}` });
      } else {
        results.push({ host, ok: true, expectedSha: pinnedSha, installedSha: gotSha });
      }
    }

    const allOk = results.every((r) => r.ok);
    if (!allOk && opts.rollbackOnFailure) {
      const rb = rollbackDesiredSha({
        railDir: opts.railDir,
        by: actor,
        now,
        lockHeld: true,
        ...(opts.fsOps ? { fsOps: opts.fsOps } : {}),
      });
      return {
        ok: false,
        pinnedSha,
        reason: 'host-install-failed',
        results,
        rolledBackTo: rb.ok ? rb.rolledBackTo : null,
      };
    }

    return {
      ok: allOk,
      pinnedSha,
      ...(allOk ? {} : { reason: 'host-install-failed' }),
      results,
    };
  } finally {
    lock.release();
  }
}
