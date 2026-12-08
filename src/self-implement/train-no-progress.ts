/**
 * TRAIN-NO-PROGRESS-20M-DETECT-1 — 20-minute no-landing detector contract.
 *
 * Complements `src/kit/train-stall/train-stall.ts` with:
 * - synthetic-clock boundary tracking (`< thresholdMin` vs `>= thresholdMin`),
 * - landing-triggered episode reset,
 * - inherited `/proc/<pid>/fd` queue-lock holder PID inspection,
 * - single deduplicated incident per stall episode carrying last serve event + lock-holder PID.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const MINUTE_MS = 60_000;

export interface ServeEventEvidence {
  readonly event: string;
  readonly at: string;
  readonly pid?: number | null;
}

export interface QueueLockEvidence {
  readonly path: string;
  readonly held: boolean;
  readonly holderPid: number | null;
  readonly inheritedFromPid?: number | null;
  readonly fd?: string | null;
}

export interface NoProgressInput {
  readonly nowMs: number;
  /** Caller-supplied no-landing threshold in minutes (e.g. `stall_min` from train-manager agent.yaml). */
  readonly thresholdMin: number;
  readonly queued: number;
  readonly lastLandingAtMs: number | null;
  readonly serveEvent: ServeEventEvidence | null;
  readonly queueLock: QueueLockEvidence | null;
  readonly incidentOwner?: string;
}

export interface NoProgressIncident {
  readonly id: string;
  readonly key: string;
  readonly owner: string;
  readonly severity: 'P0' | 'P1';
  readonly openedAt: string;
  readonly noLandingMin: number;
  readonly queued: number;
  readonly lastLandingAt: string | null;
  readonly serveEvent: ServeEventEvidence | null;
  readonly queueLock: QueueLockEvidence | null;
  readonly detail: string;
  readonly refs: readonly string[];
}

export interface NoProgressEvaluation {
  readonly stalled: boolean;
  readonly elapsedMin: number | null;
  readonly deduplicated: boolean;
  readonly reset: boolean;
  readonly emittedIncident: NoProgressIncident | null;
  readonly resolvedIncident: NoProgressIncident | null;
  readonly activeIncident: NoProgressIncident | null;
}

function safeRealpath(target: string): string {
  try { return realpathSync(target); } catch { return target; }
}

/** Parse PPid from Linux `/proc/<pid>/status` when present; null otherwise. */
function readProcPpid(procRoot: string, pid: number): number | null {
  try {
    const raw = readFileSync(join(procRoot, String(pid), 'status'), 'utf8');
    const m = /^PPid:\s*(\d+)/mu.exec(raw);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Probe `/proc/<pid>/fd` (or a synthetic proc root in tests) for holders of `lockPath`,
 * preferring an inherited child holder (`pid !== servePid`) when multiple processes share the open fd.
 */
export function probeInheritedQueueLockHolder(opts: {
  readonly lockPath: string;
  readonly servePid?: number | null;
  readonly procRoot?: string;
}): QueueLockEvidence {
  const procRoot = opts.procRoot ?? '/proc';
  if (!existsSync(procRoot)) {
    return { path: opts.lockPath, held: false, holderPid: null, inheritedFromPid: null, fd: null };
  }
  const canonicalLock = safeRealpath(opts.lockPath);
  const matches: Array<{ pid: number; fd: string; ppid: number | null }> = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(procRoot).filter((name) => /^\d+$/u.test(name));
  } catch {
    return { path: opts.lockPath, held: false, holderPid: null, inheritedFromPid: null, fd: null };
  }
  for (const name of entries) {
    const pid = Number(name);
    const fdDir = join(procRoot, name, 'fd');
    let fds: string[] = [];
    try {
      if (!lstatSync(fdDir).isDirectory()) continue;
      fds = readdirSync(fdDir);
    } catch {
      continue;
    }
    for (const fdName of fds) {
      let target: string;
      try {
        target = readlinkSync(join(fdDir, fdName));
      } catch {
        continue;
      }
      if (target === opts.lockPath || safeRealpath(target) === canonicalLock) {
        matches.push({ pid, fd: fdName, ppid: readProcPpid(procRoot, pid) });
        break;
      }
    }
  }
  if (!matches.length) {
    return { path: opts.lockPath, held: false, holderPid: null, inheritedFromPid: null, fd: null };
  }
  const servePid = opts.servePid ?? null;
  const nonServe = servePid !== null ? matches.find((m) => m.pid !== servePid) : undefined;
  const chosen = nonServe ?? matches[0]!;
  const inheritedFromPid =
    servePid !== null && chosen.pid !== servePid
      ? (chosen.ppid === servePid || matches.some((m) => m.pid === servePid) ? servePid : chosen.ppid)
      : chosen.ppid;
  return {
    path: opts.lockPath,
    held: true,
    holderPid: chosen.pid,
    inheritedFromPid: inheritedFromPid ?? null,
    fd: chosen.fd,
  };
}

function buildIncident(input: NoProgressInput, elapsedMin: number, episodeSeq: number): NoProgressIncident {
  const owner = input.incidentOwner?.trim() || 'RUN-DOCTOR';
  const key = 'train-no-progress';
  const openedAt = new Date(input.nowMs).toISOString();
  const lastLandingAt = input.lastLandingAtMs !== null && Number.isFinite(input.lastLandingAtMs)
    ? new Date(input.lastLandingAtMs).toISOString()
    : null;
  const serveSummary = input.serveEvent
    ? `${input.serveEvent.event}@${input.serveEvent.at}${input.serveEvent.pid ? `(pid:${input.serveEvent.pid})` : ''}`
    : 'none';
  const lockSummary = input.queueLock
    ? `${input.queueLock.path} ${input.queueLock.held ? `held(pid:${input.queueLock.holderPid ?? 'unknown'}${input.queueLock.inheritedFromPid ? `<-serve:${input.queueLock.inheritedFromPid}` : ''})` : 'free'}`
    : 'unknown';
  const refs = [
    `incident:${key}`,
    `episode:${episodeSeq}`,
    ...(input.serveEvent?.pid ? [`serve-pid:${input.serveEvent.pid}`] : []),
    ...(input.queueLock?.holderPid ? [`lock-pid:${input.queueLock.holderPid}`] : []),
  ];
  return {
    id: `${key}#${episodeSeq}`,
    key,
    owner,
    severity: 'P0',
    openedAt,
    noLandingMin: Math.round(elapsedMin * 10) / 10,
    queued: input.queued,
    lastLandingAt,
    serveEvent: input.serveEvent,
    queueLock: input.queueLock,
    detail: `train no-progress ${Math.round(elapsedMin)}m (queued=${input.queued}) · serve=${serveSummary} · queue-lock=${lockSummary}`,
    refs,
  };
}

export interface TrainNoProgressDetector {
  evaluate(input: NoProgressInput): NoProgressEvaluation;
  currentIncident(): NoProgressIncident | null;
}

/** Create a stateful detector enforcing threshold boundaries, landing resets, and per-episode deduplication. */
export function createTrainNoProgressDetector(): TrainNoProgressDetector {
  let active: NoProgressIncident | null = null;
  let lastSeenLandingMs: number | null = null;
  let episodeSeq = 0;

  return {
    currentIncident() {
      return active;
    },
    evaluate(input: NoProgressInput): NoProgressEvaluation {
      if (!Number.isFinite(input.thresholdMin) || input.thresholdMin <= 0) {
        throw new Error(`thresholdMin must be a positive finite number, got ${input.thresholdMin}`);
      }
      const thresholdMs = input.thresholdMin * MINUTE_MS;
      const landingMs = input.lastLandingAtMs !== null && Number.isFinite(input.lastLandingAtMs)
        ? input.lastLandingAtMs
        : null;

      let resolvedIncident: NoProgressIncident | null = null;
      let reset = false;

      if (landingMs !== null && (lastSeenLandingMs === null || landingMs > lastSeenLandingMs)) {
        lastSeenLandingMs = landingMs;
        if (active) {
          resolvedIncident = active;
          active = null;
          reset = true;
        }
      }

      if (input.queued < 1) {
        if (active) {
          resolvedIncident = active;
          active = null;
          reset = true;
        }
        return {
          stalled: false,
          elapsedMin: 0,
          deduplicated: false,
          reset,
          emittedIncident: null,
          resolvedIncident,
          activeIncident: null,
        };
      }

      if (landingMs === null || input.nowMs < landingMs) {
        return {
          stalled: false,
          elapsedMin: null,
          deduplicated: false,
          reset,
          emittedIncident: null,
          resolvedIncident,
          activeIncident: active,
        };
      }

      const elapsedMs = input.nowMs - landingMs;
      const elapsedMin = elapsedMs / MINUTE_MS;
      if (elapsedMs < thresholdMs) {
        return {
          stalled: false,
          elapsedMin,
          deduplicated: false,
          reset,
          emittedIncident: null,
          resolvedIncident,
          activeIncident: active,
        };
      }

      if (active) {
        return {
          stalled: true,
          elapsedMin,
          deduplicated: true,
          reset,
          emittedIncident: null,
          resolvedIncident,
          activeIncident: active,
        };
      }

      episodeSeq += 1;
      active = buildIncident(input, elapsedMin, episodeSeq);
      return {
        stalled: true,
        elapsedMin,
        deduplicated: false,
        reset,
        emittedIncident: active,
        resolvedIncident,
        activeIncident: active,
      };
    },
  };
}
