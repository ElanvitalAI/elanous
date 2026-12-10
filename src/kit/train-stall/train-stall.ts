/** HOMEOSTASIS-MEASURE-TO-ACTION-1 — shared stall check for a landing train.
 *  Queue lock, then the latest serve event, then one silent restart, wired with the 20m no-progress incident detector. */
import {
  createTrainNoProgressDetector,
  type NoProgressEvaluation,
  type QueueLockEvidence,
  type TrainNoProgressDetector,
} from '../../self-implement/train-no-progress.js';
import {
  loadIncidentPolicy,
  raise as raiseIncident,
  readIncidents,
  resolve as resolveIncident,
  type IncidentIo,
} from '../incident/index.js';

export interface StallProgress {
  at: string;
  event: 'landing' | 'landed';
}

export interface QueueLockCheck {
  path: string;
  held: boolean;
  /** A lock held with no owner is unreadable — restart stays closed. */
  owner: string | null;
}

export interface ServeEventCheck {
  at: string;
  event: string;
  /** The serve loop is still moving (a train is in flight or a car just moved). */
  inFlight: boolean;
  pid?: number | null;
}

export interface StallReceipt {
  kind: 'queue-lock' | 'serve-event' | 'restart';
  at: string;
  line: string;
}

export interface StallInput {
  now: Date;
  /** Minutes without landing/landed progress before a queued train is stalled. From agent.yaml. */
  stallMin: number;
  lastProgress: StallProgress | null;
  /** Cars still waiting. An empty queue is not a stall. */
  queued: number;
  queueLock: QueueLockCheck | null;
  serve: ServeEventCheck | null;
  /** /proc lock-holder evidence probed alongside the queue lock check. */
  lockHolder?: QueueLockEvidence | null;
  /** Live state root owning this train monitor (binds persistent detector state and incident ledger). */
  stateRoot?: string;
  /** Explicit incident ledger port for live tests/sims. */
  incidents?: IncidentIo | null;
  /** Explicit detector instance for caller-scoped episode tracking. */
  noProgressDetector?: TrainNoProgressDetector;
  /** Called only after both checks are recorded. Must not send mail. null = the restart was requested (a ledger row) but no
   *  progress is known yet — the receipt says so instead of claiming progress. */
  restart(): StallProgress | null;
}

export interface StallResult {
  stalled: boolean;
  restarted: boolean;
  receipts: StallReceipt[];
  /** Why a stalled train was left alone. */
  held?: string;
  /** Live 20-minute no-progress detector evaluation for this monitoring tick. */
  noProgress?: NoProgressEvaluation;
}

const detectorsByRoot = new Map<string, TrainNoProgressDetector>();
const KEY_NO_PROGRESS = 'train-no-progress';
const BY_TRAIN_MANAGER = 'TRAIN-MANAGER';

function detectorForRoot(stateRoot: string): TrainNoProgressDetector {
  let detector = detectorsByRoot.get(stateRoot);
  if (!detector) {
    detector = createTrainNoProgressDetector();
    detectorsByRoot.set(stateRoot, detector);
  }
  return detector;
}

function resolveIncidentIo(input: StallInput): IncidentIo | null {
  if (input.incidents) return input.incidents;
  if (!input.stateRoot) return null;
  const { policy } = loadIncidentPolicy();
  return policy ? { stateRoot: input.stateRoot, policy } : null;
}

function parseOwnerPid(owner: string | null): number | null {
  if (!owner) return null;
  const match = /\bpid:(\d+)\b/u.exec(owner);
  return match ? Number(match[1]) : null;
}

function evaluateLiveNoProgress(input: StallInput): NoProgressEvaluation | undefined {
  const detector = input.noProgressDetector ?? (input.stateRoot ? detectorForRoot(input.stateRoot) : null);
  if (!detector) return undefined;

  const lastLandingMsRaw = input.lastProgress ? Date.parse(input.lastProgress.at) : Number.NaN;
  const lastLandingAtMs = Number.isFinite(lastLandingMsRaw) ? lastLandingMsRaw : null;
  const serveEvent = input.serve
    ? {
        event: input.serve.event,
        at: input.serve.at,
        ...(typeof input.serve.pid === 'number' && Number.isFinite(input.serve.pid) ? { pid: input.serve.pid } : {}),
      }
    : null;
  const queueLock: QueueLockEvidence | null = input.lockHolder ?? (
    input.queueLock
      ? { path: input.queueLock.path, held: input.queueLock.held, holderPid: parseOwnerPid(input.queueLock.owner) }
      : null
  );

  const evaluation = detector.evaluate({
    nowMs: input.now.getTime(),
    thresholdMin: input.stallMin,
    queued: input.queued,
    lastLandingAtMs,
    serveEvent,
    queueLock,
  });

  const io = resolveIncidentIo(input);
  if (io) {
    if (evaluation.emittedIncident) {
      const inc = evaluation.emittedIncident;
      raiseIncident(io, {
        key: inc.key,
        owner: inc.owner,
        severity: inc.severity,
        by: BY_TRAIN_MANAGER,
        detail: inc.detail,
        refs: [...inc.refs],
      }, input.now);
    } else if (!evaluation.stalled) {
      const open = readIncidents(io).find((row) => row.key === KEY_NO_PROGRESS && row.state !== 'resolved');
      const detectedAtMs = open ? Date.parse(open.detectedAt) : Number.NaN;
      const landedAfterOpen = lastLandingAtMs !== null && Number.isFinite(detectedAtMs) && detectedAtMs < lastLandingAtMs;
      if (open && (input.queued < 1 || evaluation.resolvedIncident !== null || evaluation.reset || landedAfterOpen)) {
        resolveIncident(io, KEY_NO_PROGRESS, {
          by: BY_TRAIN_MANAGER,
          why: input.queued < 1
            ? 'train queue cleared'
            : `landing progress resumed (${input.lastProgress?.at ?? input.now.toISOString()})`,
        }, input.now);
      }
    }
  }

  return evaluation;
}

/** Minutes since `at` · null = unreadable (or in the future) — never «old enough». */
const ageMin = (at: string, now: Date): number | null => {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const m = (now.getTime() - t) / 60_000;
  return m >= 0 ? m : null;
};

/** Queue lock, then serve event, then one silent restart. A moving serve loop or an unreadable check does not restart. */
export function recoverStalledTrain(input: StallInput): StallResult {
  const noProgress = evaluateLiveNoProgress(input);
  const attach = (result: StallResult): StallResult => (noProgress ? { ...result, noProgress } : result);

  if (input.queued < 1) return attach({ stalled: false, restarted: false, receipts: [] });
  // No landing/landed row is no evidence that stallMin has passed — hold, never restart on absence.
  if (!input.lastProgress) return attach({ stalled: false, restarted: false, receipts: [], held: 'no progress row to measure the stall from' });
  const progressAge = ageMin(input.lastProgress.at, input.now);
  if (progressAge === null) return attach({ stalled: false, restarted: false, receipts: [], held: 'progress time unreadable' });
  if (progressAge < input.stallMin) return attach({ stalled: false, restarted: false, receipts: [] });

  const at = input.now.toISOString();
  const receipts: StallReceipt[] = [];
  if (!input.queueLock) return attach({ stalled: true, restarted: false, receipts, held: 'queue lock unreadable' });
  receipts.push({
    kind: 'queue-lock',
    at,
    line: `queue-lock ${input.queueLock.path} ${input.queueLock.held ? `held by ${input.queueLock.owner ?? 'unknown'}` : 'free'}`,
  });
  if (input.queueLock.held && !input.queueLock.owner) {
    return attach({ stalled: true, restarted: false, receipts, held: 'queue lock held without an owner' });
  }
  if (!input.serve) return attach({ stalled: true, restarted: false, receipts, held: 'serve event unreadable' });
  receipts.push({
    kind: 'serve-event',
    at,
    line: `serve-event ${input.serve.event} @ ${input.serve.at}${input.serve.inFlight ? ' · in flight' : ''}`,
  });
  // Any serve event inside the window is movement (a car moved · a train finished), in flight or not. An unreadable time holds.
  const serveAge = ageMin(input.serve.at, input.now);
  if (serveAge === null) return attach({ stalled: true, restarted: false, receipts, held: 'serve event time unreadable' });
  if (serveAge < input.stallMin) return attach({ stalled: true, restarted: false, receipts, held: 'serve loop still moving' });

  const next = input.restart();
  receipts.push({ kind: 'restart', at, line: next ? `restart silent · progress ${next.event} @ ${next.at}` : 'restart silent · requested (ledger row) · no progress yet' });
  return attach({ stalled: true, restarted: next !== null, receipts, ...(next ? {} : { held: 'restart requested · waiting for the serve loop' }) });
}
