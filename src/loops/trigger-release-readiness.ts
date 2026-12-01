// TRIGGER-RELEASE-READINESS (0.4.3 P2 · Trigger ⑥ 발행 준비):
// Evaluates STAGE_CONDITIONS via `evaluateCountdown` (`scripts/release-loop/release-countdown.ts`) with
// time acting strictly as a constraint (never the trigger). When all stage conditions are GO and clock
// constraints are satisfied, arms `release-loop` under canonical `dedupeKey: release:<version>:<stage>`
// through the durable SQLite trigger registry (`registerGraphTriggerRun`). Concurrent invocations from
// multiple doors share the same `(triggerId, dedupeKey)` so exactly 1 run is armed per stage and any
// concurrent/second door returns `status: 'duplicate'`.
import {
  evaluateCountdown,
  STAGE_CONDITIONS,
  type CountdownConditions,
  type CountdownHold,
  type CountdownStage,
  type CountdownVerdict,
} from '../../scripts/release-loop/release-countdown.js';
import { registerGraphTriggerRun, type RegisteredGraphTriggerRun } from './registry.js';

export type ReleaseClockConstraintHoldCode = 'CLOCK_BEFORE_EARLIEST' | 'CLOCK_BLACKOUT_WINDOW';

export interface ReleaseBlackoutWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly reason?: string;
}

export interface ReleaseClockConstraint {
  readonly nowMs: number;
  readonly earliestAtMs?: number;
  readonly blackoutWindows?: readonly ReleaseBlackoutWindow[];
}

export interface ReleaseReadinessClockHold {
  readonly code: ReleaseClockConstraintHoldCode;
  readonly detail: string;
}

export interface ReleaseReadinessEvaluation {
  readonly version: string;
  readonly stage: CountdownStage;
  readonly dedupeKey: string;
  readonly countdown: CountdownVerdict;
  readonly clockHolds: readonly ReleaseReadinessClockHold[];
  readonly ready: boolean;
}

export interface ReleaseReadinessArmInput {
  readonly version: string;
  readonly stage: CountdownStage;
  readonly conditions: CountdownConditions;
  readonly clock?: ReleaseClockConstraint;
  /** Caller door label for audit/observability (does NOT change dedupeKey or triggerId). */
  readonly door?: string;
  /** Optional target graph id (defaults to 'release-loop'). */
  readonly graphId?: string;
}

export interface ReleaseReadinessArmOptions {
  readonly registryRoot: string;
  readonly stateRoot: string;
  readonly launch?: (ctx: {
    readonly version: string;
    readonly stage: CountdownStage;
    readonly dedupeKey: string;
    readonly runId: string;
    readonly door: string;
  }) => Promise<void> | void;
}

export type ReleaseReadinessArmResult =
  | {
      readonly status: 'held';
      readonly version: string;
      readonly stage: CountdownStage;
      readonly dedupeKey: string;
      readonly door: string;
      readonly holds: readonly CountdownHold[];
      readonly clockHolds: readonly ReleaseReadinessClockHold[];
    }
  | {
      readonly status: 'armed' | 'duplicate';
      readonly version: string;
      readonly stage: CountdownStage;
      readonly dedupeKey: string;
      readonly door: string;
      readonly runId: string;
      readonly registration: RegisteredGraphTriggerRun;
    };

export const releaseReadinessTriggerId = 'trigger:release-readiness';
export const releaseLoopGraphId = 'release-loop';

/** Canonical Trigger ⑥ dedupe key: `release:<version>:<stage>`. */
export function releaseReadinessDedupeKey(version: string, stage: CountdownStage): string {
  return `release:${version}:${stage}`;
}

/** Evaluate clock constraints (time is a constraint, never the trigger). */
export function evaluateReleaseClockConstraints(clock?: ReleaseClockConstraint): ReleaseReadinessClockHold[] {
  if (!clock) return [];
  const holds: ReleaseReadinessClockHold[] = [];
  if (clock.earliestAtMs !== undefined && clock.nowMs < clock.earliestAtMs) {
    holds.push({
      code: 'CLOCK_BEFORE_EARLIEST',
      detail: `now ${new Date(clock.nowMs).toISOString()} < earliest ${new Date(clock.earliestAtMs).toISOString()}`,
    });
  }
  for (const win of clock.blackoutWindows ?? []) {
    if (clock.nowMs >= win.startMs && clock.nowMs < win.endMs) {
      holds.push({
        code: 'CLOCK_BLACKOUT_WINDOW',
        detail: win.reason
          ? `inside blackout (${win.reason})`
          : `inside blackout [${new Date(win.startMs).toISOString()}, ${new Date(win.endMs).toISOString()})`,
      });
    }
  }
  return holds;
}

/** Pure Trigger ⑥ readiness evaluation: requires ALL STAGE_CONDITIONS to be probed & GO plus zero clock holds. */
export function evaluateReleaseReadinessTrigger(
  version: string,
  stage: CountdownStage,
  conditions: CountdownConditions,
  clock?: ReleaseClockConstraint,
): ReleaseReadinessEvaluation {
  const countdown = evaluateCountdown(stage, conditions);
  // Fail-closed: Trigger ⑥ requires every declared STAGE_CONDITIONS entry to be observed & GO (never skip).
  const missingHolds: CountdownHold[] = [];
  for (const skippedName of countdown.skipped) {
    const code = skippedName === 'schedule' ? 'SCHEDULE_MISSING'
      : skippedName === 'baseSha' ? 'BASE_SHA_MISMATCH'
      : skippedName === 'image' ? 'IMAGE_NOT_READY'
      : skippedName === 'traffic' ? 'TRAFFIC_NOT_PREPPED'
      : skippedName === 'hosts' ? 'HOST_UNREACHABLE'
      : skippedName === 'credentials' ? 'CREDENTIAL_STALE'
      : 'APPROVAL_MARKER_ABSENT';
    missingHolds.push({ code, detail: `unobserved stage condition: ${skippedName}` });
  }
  const combinedCountdown: CountdownVerdict = {
    stage,
    go: countdown.go && missingHolds.length === 0,
    holds: [...countdown.holds, ...missingHolds],
    skipped: countdown.skipped,
  };
  const clockHolds = evaluateReleaseClockConstraints(clock);
  return {
    version,
    stage,
    dedupeKey: releaseReadinessDedupeKey(version, stage),
    countdown: combinedCountdown,
    clockHolds,
    ready: combinedCountdown.go && clockHolds.length === 0,
  };
}

/**
 * Arm `release-loop` via Trigger ⑥ (`release:<version>:<stage>`).
 * Uses ONE shared `(triggerId, dedupeKey)` in the durable SQLite trigger registry so two doors calling
 * concurrently for the same `(version, stage)` produce exactly 1 `armed` run and 1 `duplicate`.
 */
export async function armReleaseReadinessTrigger(
  input: ReleaseReadinessArmInput,
  options: ReleaseReadinessArmOptions,
): Promise<ReleaseReadinessArmResult> {
  const door = input.door ?? 'default';
  const evaluation = evaluateReleaseReadinessTrigger(input.version, input.stage, input.conditions, input.clock);
  if (!evaluation.ready) {
    return {
      status: 'held',
      version: input.version,
      stage: input.stage,
      dedupeKey: evaluation.dedupeKey,
      door,
      holds: evaluation.countdown.holds,
      clockHolds: evaluation.clockHolds,
    };
  }

  const targetGraphId = input.graphId ?? releaseLoopGraphId;
  const registration = registerGraphTriggerRun(
    {
      triggerId: releaseReadinessTriggerId,
      dedupeKey: evaluation.dedupeKey,
      graphId: targetGraphId,
    },
    {
      registryRoot: options.registryRoot,
      stateRoot: options.stateRoot,
    },
  );

  if (!registration.created) {
    return {
      status: 'duplicate',
      version: input.version,
      stage: input.stage,
      dedupeKey: evaluation.dedupeKey,
      door,
      runId: registration.runId,
      registration,
    };
  }

  if (options.launch) {
    await options.launch({
      version: input.version,
      stage: input.stage,
      dedupeKey: evaluation.dedupeKey,
      runId: registration.runId,
      door,
    });
  }

  return {
    status: 'armed',
    version: input.version,
    stage: input.stage,
    dedupeKey: evaluation.dedupeKey,
    door,
    runId: registration.runId,
    registration,
  };
}

export { STAGE_CONDITIONS };
