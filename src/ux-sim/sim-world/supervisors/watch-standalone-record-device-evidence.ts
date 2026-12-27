// watch-standalone-record-device-evidence.ts — Sandboxed real-device evidence helper for WATCH-STANDALONE-RECORD.
// Acquires a paired Watch + iPhone harness inside a sandboxed universe directory, captures recording, battery,
// handoff, deferred-transfer, termination, and independent audio evidence, reports missing access or evidence as
// a structured blocker, and guarantees LIFO resource cleanup even when a check throws.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

export const WATCH_RECORD_TARGET_SECONDS = 3_600;
export const WATCH_RECORD_DURATION_TOLERANCE_SECONDS = 2.0;
export const WATCH_RECORD_MIN_BATTERY_LEVEL = 0.08;
export const WATCH_RECORD_MIN_STORAGE_BYTES = 32 * 1_048_576;
export const DEFAULT_HARNESS_LOCK_TTL_MS = 60_000;

export type EvidenceBlockerKind =
  | 'missing-access'
  | 'missing-evidence'
  | 'concurrent-acquisition'
  | 'sandbox-escape'
  | 'harness-error';

export interface EvidenceBlocker {
  readonly kind: EvidenceBlockerKind;
  readonly reason: string;
  readonly missing: readonly string[];
}

export interface WatchRecordingEvidence {
  readonly durationSeconds: number;
  readonly screenOff: boolean;
  readonly explicitTap: boolean;
  readonly alwaysOnListening: boolean;
  readonly byteCount: number;
  readonly filePath: string;
}

export interface WatchBatteryEvidence {
  readonly monitoringEnabled: boolean;
  readonly startLevel: number;
  readonly endLevel: number;
  readonly delta: number;
}

export interface WatchHandoffEvidence {
  readonly received: boolean;
  readonly storedInLocalRecordingStore: boolean;
  readonly fileProtectionApplied: boolean;
  readonly durationSeconds: number;
}

export interface WatchDeferredTransferEvidence {
  readonly queuedWhileAway: boolean;
  readonly transferredAfterReconnect: boolean;
  readonly pendingCountAfter: number;
}

export interface WatchTerminationEvidence {
  readonly lowBatteryCode: string;
  readonly lowBatteryMessage: string;
  readonly lowStorageCode: string;
  readonly lowStorageMessage: string;
}

export interface WatchIndependentAudioEvidence {
  readonly actualDurationSeconds: number;
  readonly gapCount: number;
  readonly byteCount: number;
  readonly sttVerified: boolean;
}

export interface WatchRecordDeviceEvidenceBundle {
  readonly recording: WatchRecordingEvidence | null;
  readonly battery: WatchBatteryEvidence | null;
  readonly handoff: WatchHandoffEvidence | null;
  readonly deferredTransfer: WatchDeferredTransferEvidence | null;
  readonly termination: WatchTerminationEvidence | null;
  readonly independentAudio: WatchIndependentAudioEvidence | null;
}

export interface AcquiredDeviceResource {
  readonly name: string;
  release(): void | Promise<void>;
}

export interface WatchDeviceHarnessSession {
  readonly sandboxDir: string;
  readonly resources: AcquiredDeviceResource[];
  captureEvidence(): Promise<Partial<WatchRecordDeviceEvidenceBundle>>;
  release(): Promise<void>;
}

export interface WatchDeviceHarnessAdapter {
  acquire(sandboxDir: string): Promise<
    | { readonly ok: true; readonly session: WatchDeviceHarnessSession }
    | { readonly ok: false; readonly reason: string }
  >;
}

export interface WatchEvidenceCaptureOptions {
  readonly universeRoot: string;
  readonly adapter: WatchDeviceHarnessAdapter;
  readonly sandboxName?: string;
  readonly ownerId?: string;
  readonly lockTtlMs?: number;
  readonly nowMs?: () => number;
  readonly envOverrides?: Readonly<Record<string, string | undefined>>;
  readonly onCleanup?: (report: {
    readonly releasedResources: readonly string[];
    readonly cleanupErrors: readonly string[];
  }) => void;
}

export interface WatchEvidenceCaptureResult {
  readonly status: 'captured' | 'blocked';
  readonly evidence: WatchRecordDeviceEvidenceBundle | null;
  readonly blocker: EvidenceBlocker | null;
  readonly released: boolean;
  readonly releasedResources: readonly string[];
  readonly cleanupErrors: readonly string[];
}

interface LockPayload {
  readonly ownerId: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

/** Ensures a target path stays strictly inside `rootDir` (no writes outside the scene universe). */
export function assertInsideSandbox(rootDir: string, targetPath: string): string {
  const absRoot = resolve(rootDir);
  const absTarget = resolve(absRoot, targetPath);
  const rel = relative(absRoot, absTarget);
  if (rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith(`..${'\\'}`) || isAbsolute(rel)) {
    throw new Error(`Sandbox escape refused: ${targetPath} resolves outside ${absRoot}`);
  }
  return absTarget;
}

function acquireSandboxLock(
  lockPath: string,
  ownerId: string,
  nowMs: number,
  ttlMs: number,
): { acquired: true } | { acquired: false; reason: string } {
  const payload: LockPayload = {
    ownerId,
    acquiredAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, JSON.stringify(payload), 'utf8');
      } finally {
        closeSync(fd);
      }
      return { acquired: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        return { acquired: false, reason: `Lock creation failed: ${err instanceof Error ? err.message : String(err)}` };
      }

      // Existing lock: check if it is stale/expired or corrupt.
      let existing: LockPayload | null = null;
      try {
        const raw = readFileSync(lockPath, 'utf8');
        existing = JSON.parse(raw) as LockPayload;
      } catch {
        // Corrupt or unreadable lock file from a mid-write crash: check mtime for staleness.
        try {
          const st = statSync(lockPath);
          if (nowMs - st.mtimeMs >= ttlMs) {
            rmSync(lockPath, { force: true });
            continue;
          }
        } catch {
          continue;
        }
        return { acquired: false, reason: 'Sandbox harness lock is unreadable and not yet expired' };
      }

      if (existing && typeof existing.expiresAtMs === 'number' && nowMs >= existing.expiresAtMs) {
        rmSync(lockPath, { force: true });
        continue;
      }

      return {
        acquired: false,
        reason: `Sandbox harness already locked by ${existing?.ownerId ?? 'unknown'}`,
      };
    }
  }

  return { acquired: false, reason: 'Could not acquire sandbox harness lock after stale cleanup' };
}

function releaseSandboxLock(lockPath: string, ownerId: string): void {
  if (!existsSync(lockPath)) return;
  try {
    const raw = readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (parsed.ownerId === ownerId) {
      unlinkSync(lockPath);
    }
  } catch {
    // Only remove unreadable lock if we are cleaning up our own attempt; leave intact otherwise.
  }
}

function applyEnvOverrides(
  overrides: Readonly<Record<string, string | undefined>> | undefined,
): () => void {
  if (!overrides) return () => {};
  const previous = new Map<string, { existed: boolean; value: string | undefined }>();
  for (const [key, val] of Object.entries(overrides)) {
    const existed = Object.prototype.hasOwnProperty.call(process.env, key);
    previous.set(key, { existed, value: process.env[key] });
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  return () => {
    for (const [key, prev] of previous.entries()) {
      if (!prev.existed || prev.value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev.value;
      }
    }
  };
}

/** Validates all six required real-device evidence domains; returns missing/invalid keys. */
export function validateDeviceEvidence(
  sandboxDir: string,
  raw: Partial<WatchRecordDeviceEvidenceBundle> | null | undefined,
): { valid: true; bundle: WatchRecordDeviceEvidenceBundle } | { valid: false; missing: string[]; reason: string } {
  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      missing: ['recording', 'battery', 'handoff', 'deferredTransfer', 'termination', 'independentAudio'],
      reason: 'Device harness returned empty or unreadable evidence payload',
    };
  }

  const missing: string[] = [];

  const rec = raw.recording ?? null;
  if (
    !rec ||
    !Number.isFinite(rec.durationSeconds) ||
    rec.durationSeconds < WATCH_RECORD_TARGET_SECONDS ||
    rec.screenOff !== true ||
    rec.explicitTap !== true ||
    rec.alwaysOnListening !== false ||
    !Number.isFinite(rec.byteCount) ||
    rec.byteCount <= 0 ||
    !rec.filePath
  ) {
    missing.push('recording');
  } else {
    try {
      assertInsideSandbox(sandboxDir, rec.filePath);
    } catch {
      missing.push('recording');
    }
  }

  const bat = raw.battery ?? null;
  if (
    !bat ||
    bat.monitoringEnabled !== true ||
    !Number.isFinite(bat.startLevel) ||
    !Number.isFinite(bat.endLevel) ||
    !Number.isFinite(bat.delta) ||
    bat.startLevel < 0 ||
    bat.startLevel > 1 ||
    bat.endLevel < 0 ||
    bat.endLevel > 1 ||
    bat.delta < 0
  ) {
    missing.push('battery');
  }

  const handoff = raw.handoff ?? null;
  if (
    !handoff ||
    handoff.received !== true ||
    handoff.storedInLocalRecordingStore !== true ||
    handoff.fileProtectionApplied !== true ||
    !Number.isFinite(handoff.durationSeconds) ||
    handoff.durationSeconds < WATCH_RECORD_TARGET_SECONDS
  ) {
    missing.push('handoff');
  }

  const deferred = raw.deferredTransfer ?? null;
  if (
    !deferred ||
    deferred.queuedWhileAway !== true ||
    deferred.transferredAfterReconnect !== true ||
    deferred.pendingCountAfter !== 0
  ) {
    missing.push('deferredTransfer');
  }

  const term = raw.termination ?? null;
  if (
    !term ||
    term.lowBatteryCode !== 'low_battery' ||
    !term.lowBatteryMessage ||
    term.lowStorageCode !== 'low_storage' ||
    !term.lowStorageMessage
  ) {
    missing.push('termination');
  }

  const audio = raw.independentAudio ?? null;
  if (
    !audio ||
    !Number.isFinite(audio.actualDurationSeconds) ||
    Math.abs(audio.actualDurationSeconds - WATCH_RECORD_TARGET_SECONDS) > WATCH_RECORD_DURATION_TOLERANCE_SECONDS ||
    !Number.isFinite(audio.gapCount) ||
    audio.gapCount !== 0 ||
    !Number.isFinite(audio.byteCount) ||
    audio.byteCount <= 0 ||
    audio.sttVerified !== true
  ) {
    missing.push('independentAudio');
  }

  if (missing.length > 0) {
    return {
      valid: false,
      missing,
      reason: `Missing or invalid real-device evidence: ${missing.join(', ')}`,
    };
  }

  return {
    valid: true,
    bundle: {
      recording: rec!,
      battery: bat!,
      handoff: handoff!,
      deferredTransfer: deferred!,
      termination: term!,
      independentAudio: audio!,
    },
  };
}

/**
 * Acquires the sandboxed real-device harness, runs `fn`, and guarantees LIFO release of all acquired
 * resources, environment overrides, and sandbox lock even if `fn` throws.
 */
export async function withSandboxedWatchHarness<T>(
  options: WatchEvidenceCaptureOptions,
  fn: (ctx: {
    readonly sandboxDir: string;
    readonly session: WatchDeviceHarnessSession;
    registerResource(resource: AcquiredDeviceResource): void;
  }) => Promise<T>,
): Promise<{
  readonly value?: T;
  readonly blocked?: EvidenceBlocker;
  readonly released: boolean;
  readonly releasedResources: readonly string[];
  readonly cleanupErrors: readonly string[];
}> {
  const sandboxName = options.sandboxName ?? 'watch-record-device-evidence';
  const sandboxDir = assertInsideSandbox(options.universeRoot, sandboxName);
  mkdirSync(sandboxDir, { recursive: true });

  const ownerId = options.ownerId ?? `owner-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  const nowMs = options.nowMs ?? (() => Date.now());
  const ttlMs = options.lockTtlMs ?? DEFAULT_HARNESS_LOCK_TTL_MS;
  const lockPath = assertInsideSandbox(sandboxDir, 'harness.lock');

  const lockRes = acquireSandboxLock(lockPath, ownerId, nowMs(), ttlMs);
  if (!lockRes.acquired) {
    return {
      blocked: {
        kind: 'concurrent-acquisition',
        reason: lockRes.reason,
        missing: [],
      },
      released: true,
      releasedResources: [],
      cleanupErrors: [],
    };
  }

  const stack: AcquiredDeviceResource[] = [
    {
      name: 'sandbox-lock',
      release: () => releaseSandboxLock(lockPath, ownerId),
    },
  ];
  const releasedResources: string[] = [];
  const cleanupErrors: string[] = [];

  const restoreEnv = applyEnvOverrides(options.envOverrides);
  stack.push({
    name: 'env-overrides',
    release: restoreEnv,
  });

  const savedCwd = process.cwd();
  stack.push({
    name: 'working-directory',
    release: () => {
      if (process.cwd() !== savedCwd) {
        process.chdir(savedCwd);
      }
    },
  });

  try {
    const acquired = await options.adapter.acquire(sandboxDir);
    if (!acquired.ok) {
      return {
        blocked: {
          kind: 'missing-access',
          reason: acquired.reason || 'Real-device harness access unavailable',
          missing: ['device-access'],
        },
        released: true,
        releasedResources,
        cleanupErrors,
      };
    }

    const session = acquired.session;
    stack.push({
      name: 'device-harness-session',
      release: () => session.release(),
    });

    const value = await fn({
      sandboxDir,
      session,
      registerResource: (res) => {
        stack.push(res);
      },
    });

    return {
      value,
      released: true,
      releasedResources,
      cleanupErrors,
    };
  } finally {
    // Release every resource in LIFO order; one failing release must not stop the rest.
    for (let i = stack.length - 1; i >= 0; i--) {
      const item = stack[i]!;
      try {
        await item.release();
        releasedResources.push(item.name);
      } catch (err) {
        cleanupErrors.push(`${item.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    options.onCleanup?.({ releasedResources, cleanupErrors });
  }
}

/**
 * High-level entry point: acquires the sandboxed real-device harness, captures all 6 evidence domains,
 * reports missing access or missing evidence as a structured blocker, and guarantees cleanup.
 */
export async function captureWatchRecordDeviceEvidence(
  options: WatchEvidenceCaptureOptions,
): Promise<WatchEvidenceCaptureResult> {
  const releasedResources: string[] = [];
  const cleanupErrors: string[] = [];

  try {
    const run = await withSandboxedWatchHarness(
      {
        ...options,
        onCleanup: (report) => {
          releasedResources.push(...report.releasedResources);
          cleanupErrors.push(...report.cleanupErrors);
          options.onCleanup?.(report);
        },
      },
      async ({ sandboxDir, session }) => {
        const raw = await session.captureEvidence();
        const validation = validateDeviceEvidence(sandboxDir, raw);
        if (!validation.valid) {
          return {
            status: 'blocked' as const,
            evidence: null,
            blocker: {
              kind: 'missing-evidence' as const,
              reason: validation.reason,
              missing: validation.missing,
            },
          };
        }
        return {
          status: 'captured' as const,
          evidence: validation.bundle,
          blocker: null,
        };
      },
    );

    if (run.blocked) {
      return {
        status: 'blocked',
        evidence: null,
        blocker: run.blocked,
        released: run.released,
        releasedResources,
        cleanupErrors,
      };
    }

    return {
      status: run.value!.status,
      evidence: run.value!.evidence,
      blocker: run.value!.blocker,
      released: run.released,
      releasedResources,
      cleanupErrors,
    };
  } catch (err) {
    return {
      status: 'blocked',
      evidence: null,
      blocker: {
        kind: 'harness-error',
        reason: err instanceof Error ? err.message : String(err),
        missing: [],
      },
      released: true,
      releasedResources,
      cleanupErrors,
    };
  }
}
