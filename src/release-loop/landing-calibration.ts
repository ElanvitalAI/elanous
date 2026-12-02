import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../graph-runner/runner.js';
import type { InProcessHandlerRegistry, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';

export const LANDING_CALIBRATION_GRAPH_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../graphs/landing/landing-calibration.yaml',
);

export type LandingPriorityMode = 'balanced' | 'p0-first' | 'throughput';

export interface LandingKnobs {
  readonly batchCap: number;
  readonly preflightHost: string;
  readonly directChainEnabled: boolean;
  readonly priorityMode: LandingPriorityMode;
}

export interface LandingKnobBounds {
  readonly minBatchCap: number;
  readonly maxBatchCap: number;
  readonly allowedPreflightHosts: readonly string[];
  readonly allowedPriorityModes: readonly LandingPriorityMode[];
}

export interface LandingSensorObservation {
  readonly asOf: string;
  readonly queueDepth: number;
  readonly mergedPerHour: number;
  readonly infraRefusals: number;
  readonly gateMedianMinutes: number;
  readonly hostLoad: Readonly<Record<string, number>>;
  readonly minutesUntilCut: number | null;
  readonly publishPending: boolean;
}

export interface CalibrationAdjustment {
  readonly knob: keyof LandingKnobs;
  readonly from: LandingKnobs[keyof LandingKnobs];
  readonly to: LandingKnobs[keyof LandingKnobs];
  readonly reason: string;
}

export interface CalibrationDecisionRaise {
  readonly knob: keyof LandingKnobs;
  readonly requested: unknown;
  readonly current: unknown;
  readonly reason: string;
  readonly outOfBounds: boolean;
}

export interface CalibrationLedgerEntry {
  readonly id: string;
  readonly at: string;
  readonly kind: 'auto-adjust' | 'revert' | 'freeze' | 'noop';
  readonly previousKnobs: LandingKnobs;
  readonly nextKnobs: LandingKnobs;
  readonly adjustments: readonly CalibrationAdjustment[];
  readonly raisedDecisions: readonly CalibrationDecisionRaise[];
  readonly metrics: {
    readonly mergedPerHour: number;
    readonly infraRefusals: number;
    readonly gateMedianMinutes: number;
    readonly queueDepth: number;
  };
  readonly revertedEntryId?: string;
  readonly frozenUntil?: string;
}

export interface PriorEffectEvaluation {
  readonly status: 'none' | 'improved' | 'neutral' | 'reverted' | 'frozen';
  readonly revertedEntryId?: string;
  readonly restoredKnobs?: LandingKnobs;
  readonly recentRevertCount: number;
  readonly frozenUntil: string | null;
  readonly reason: string;
}

export interface CalibrationPlan {
  readonly nextKnobs: LandingKnobs;
  readonly adjustments: readonly CalibrationAdjustment[];
  readonly raisedDecisions: readonly CalibrationDecisionRaise[];
  readonly lowerOnlyWindow: boolean;
  readonly frozenUntil: string | null;
}

export interface LandingCalibrationRunOptions {
  readonly runId: string;
  readonly stateRoot: string;
  readonly ledgerPath: string;
  readonly now?: Date;
  readonly currentKnobs: LandingKnobs;
  readonly bounds: LandingKnobBounds;
  readonly observe: () => LandingSensorObservation | Promise<LandingSensorObservation>;
  readonly proposeKnobs?: (
    observation: LandingSensorObservation,
    currentKnobs: LandingKnobs,
  ) => Partial<LandingKnobs>;
  readonly applyKnobs?: (knobs: LandingKnobs, plan: CalibrationPlan) => void | Promise<void>;
  readonly raiseDecision?: (decision: CalibrationDecisionRaise) => void | Promise<void>;
}

export interface LandingCalibrationRunResult {
  readonly ok: boolean;
  readonly path: readonly string[];
  readonly priorEvaluation?: PriorEffectEvaluation;
  readonly plan?: CalibrationPlan;
  readonly ledgerEntry?: CalibrationLedgerEntry;
  readonly opSummaryLine: string;
  readonly error?: string;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

export function readCalibrationLedger(ledgerPath: string): CalibrationLedgerEntry[] {
  let raw: string;
  try {
    raw = readFileSync(ledgerPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: CalibrationLedgerEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    entries.push(JSON.parse(line) as CalibrationLedgerEntry);
  }
  return entries;
}

export function appendCalibrationLedger(ledgerPath: string, entry: CalibrationLedgerEntry): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** Cut-window guard: from 30 minutes before cut until publish clears, only downward adjustments are allowed. */
export function isLowerOnlyCutWindow(
  observation: Pick<LandingSensorObservation, 'minutesUntilCut' | 'publishPending'>,
  cutGuardMinutes = 30, // 출처: LAND20-HOURLY-GRAPH 컷 30분 전~발행 «내리기만»
): boolean {
  if (observation.publishPending) return true;
  return observation.minutesUntilCut !== null && observation.minutesUntilCut <= cutGuardMinutes;
}

/** Check whether the previous hour's auto-adjustment degraded landing KPIs; 2 reverts trigger a 6-hour freeze. */
export function evaluatePriorCalibrationEffect(
  entries: readonly CalibrationLedgerEntry[],
  observation: LandingSensorObservation,
  now: Date,
  revertFreezeThreshold = 2, // 출처: LAND20-HOURLY-GRAPH 되돌림 2회면 6시간 묶음
  freezeHours = 6, // 출처: LAND20-HOURLY-GRAPH 6시간 묶음
): PriorEffectEvaluation {
  const nowMs = now.getTime();
  const activeFreeze = [...entries]
    .reverse()
    .find((entry) => entry.frozenUntil && Date.parse(entry.frozenUntil) > nowMs);
  if (activeFreeze?.frozenUntil) {
    return {
      status: 'frozen',
      recentRevertCount: revertFreezeThreshold,
      frozenUntil: activeFreeze.frozenUntil,
      reason: `active 6h calibration freeze until ${activeFreeze.frozenUntil}`,
    };
  }

  const windowStartMs = nowMs - freezeHours * MS_PER_HOUR;
  const recentReverts = entries.filter(
    (entry) => entry.kind === 'revert' && Date.parse(entry.at) >= windowStartMs,
  );

  const lastEntry = entries[entries.length - 1];
  if (!lastEntry || lastEntry.kind !== 'auto-adjust') {
    return {
      status: 'none',
      recentRevertCount: recentReverts.length,
      frozenUntil: null,
      reason: 'no prior unverified auto-adjustment',
    };
  }

  const throughputDropped = observation.mergedPerHour < lastEntry.metrics.mergedPerHour;
  const refusalsSpiked = observation.infraRefusals > lastEntry.metrics.infraRefusals;
  const gateSlowed =
    observation.gateMedianMinutes > lastEntry.metrics.gateMedianMinutes * 1.25; // 출처: LAND20-HOURLY-GRAPH 다음 시간 효과 판정

  if (throughputDropped || refusalsSpiked || gateSlowed) {
    const nextRevertCount = recentReverts.length + 1;
    const frozenUntil =
      nextRevertCount >= revertFreezeThreshold
        ? new Date(nowMs + freezeHours * MS_PER_HOUR).toISOString()
        : null;
    const reasons: string[] = [];
    if (throughputDropped) reasons.push('mergedPerHour dropped');
    if (refusalsSpiked) reasons.push('infraRefusals increased');
    if (gateSlowed) reasons.push('gateMedianMinutes degraded');
    return {
      status: 'reverted',
      revertedEntryId: lastEntry.id,
      restoredKnobs: lastEntry.previousKnobs,
      recentRevertCount: nextRevertCount,
      frozenUntil,
      reason: `auto-reverted ${lastEntry.id}: ${reasons.join(', ')}`,
    };
  }

  const improved =
    observation.mergedPerHour > lastEntry.metrics.mergedPerHour ||
    observation.infraRefusals < lastEntry.metrics.infraRefusals ||
    observation.gateMedianMinutes < lastEntry.metrics.gateMedianMinutes;
  return {
    status: improved ? 'improved' : 'neutral',
    recentRevertCount: recentReverts.length,
    frozenUntil: null,
    reason: improved ? 'prior adjustment improved landing metrics' : 'prior adjustment held steady',
  };
}

/** Default hourly knob heuristic from sensor observation. */
export function defaultKnobProposal(
  observation: LandingSensorObservation,
  currentKnobs: LandingKnobs,
  bounds: LandingKnobBounds,
): Partial<LandingKnobs> {
  const proposed: {
    batchCap?: number;
    preflightHost?: string;
    directChainEnabled?: boolean;
    priorityMode?: LandingPriorityMode;
  } = {};

  if (observation.infraRefusals > 0) {
    proposed.batchCap = Math.max(bounds.minBatchCap, currentKnobs.batchCap - 1);
    proposed.directChainEnabled = false;
  } else if (observation.queueDepth > currentKnobs.batchCap * 2) { // 출처: LAND20-HOURLY-GRAPH 큐 포화 시 cap 상향 후보
    proposed.batchCap = currentKnobs.batchCap + 1;
    proposed.priorityMode = 'throughput';
  }

  const loadEntries = Object.entries(observation.hostLoad)
    .filter(([host]) => bounds.allowedPreflightHosts.includes(host))
    .sort((a, b) => a[1] - b[1]);
  const lightest = loadEntries[0];
  if (lightest && lightest[0] !== currentKnobs.preflightHost) {
    const currentLoad = observation.hostLoad[currentKnobs.preflightHost] ?? Number.POSITIVE_INFINITY;
    if (currentLoad - lightest[1] >= 0.25) { // 출처: LAND20-HOURLY-GRAPH preflight 호스트 부하 편차 전환
      proposed.preflightHost = lightest[0];
    }
  }

  return proposed;
}

/** Enforce bounds, cut-window lower-only policy, and freeze state; out-of-bounds items become decisions raises. */
export function computeCalibrationPlan(
  currentKnobs: LandingKnobs,
  proposed: Partial<LandingKnobs>,
  bounds: LandingKnobBounds,
  observation: LandingSensorObservation,
  priorEvaluation: PriorEffectEvaluation,
): CalibrationPlan {
  const lowerOnlyWindow = isLowerOnlyCutWindow(observation);
  if (priorEvaluation.frozenUntil) {
    return {
      nextKnobs: currentKnobs,
      adjustments: [],
      raisedDecisions: [],
      lowerOnlyWindow,
      frozenUntil: priorEvaluation.frozenUntil,
    };
  }

  let batchCap = currentKnobs.batchCap;
  let preflightHost = currentKnobs.preflightHost;
  let directChainEnabled = currentKnobs.directChainEnabled;
  let priorityMode = currentKnobs.priorityMode;

  const adjustments: CalibrationAdjustment[] = [];
  const raisedDecisions: CalibrationDecisionRaise[] = [];

  if (proposed.batchCap !== undefined && proposed.batchCap !== currentKnobs.batchCap) {
    if (proposed.batchCap < bounds.minBatchCap || proposed.batchCap > bounds.maxBatchCap) {
      raisedDecisions.push({
        knob: 'batchCap',
        requested: proposed.batchCap,
        current: currentKnobs.batchCap,
        reason: `requested batchCap=${proposed.batchCap} outside [${bounds.minBatchCap}, ${bounds.maxBatchCap}]`,
        outOfBounds: true,
      });
    } else if (lowerOnlyWindow && proposed.batchCap > currentKnobs.batchCap) {
      raisedDecisions.push({
        knob: 'batchCap',
        requested: proposed.batchCap,
        current: currentKnobs.batchCap,
        reason: 'cut-window lower-only policy blocks raising batchCap',
        outOfBounds: true,
      });
    } else {
      batchCap = proposed.batchCap;
      adjustments.push({
        knob: 'batchCap',
        from: currentKnobs.batchCap,
        to: proposed.batchCap,
        reason: 'within allowed batchCap bounds',
      });
    }
  }

  if (proposed.preflightHost !== undefined && proposed.preflightHost !== currentKnobs.preflightHost) {
    if (!bounds.allowedPreflightHosts.includes(proposed.preflightHost)) {
      raisedDecisions.push({
        knob: 'preflightHost',
        requested: proposed.preflightHost,
        current: currentKnobs.preflightHost,
        reason: `preflightHost=${proposed.preflightHost} is not in allowed host pool`,
        outOfBounds: true,
      });
    } else {
      preflightHost = proposed.preflightHost;
      adjustments.push({
        knob: 'preflightHost',
        from: currentKnobs.preflightHost,
        to: proposed.preflightHost,
        reason: 'within allowed preflight host pool',
      });
    }
  }

  if (
    proposed.directChainEnabled !== undefined &&
    proposed.directChainEnabled !== currentKnobs.directChainEnabled
  ) {
    if (lowerOnlyWindow && proposed.directChainEnabled === true) {
      raisedDecisions.push({
        knob: 'directChainEnabled',
        requested: true,
        current: currentKnobs.directChainEnabled,
        reason: 'cut-window lower-only policy blocks enabling directChain',
        outOfBounds: true,
      });
    } else {
      directChainEnabled = proposed.directChainEnabled;
      adjustments.push({
        knob: 'directChainEnabled',
        from: currentKnobs.directChainEnabled,
        to: proposed.directChainEnabled,
        reason: proposed.directChainEnabled ? 'enabled direct chain' : 'disabled direct chain',
      });
    }
  }

  if (proposed.priorityMode !== undefined && proposed.priorityMode !== currentKnobs.priorityMode) {
    if (!bounds.allowedPriorityModes.includes(proposed.priorityMode)) {
      raisedDecisions.push({
        knob: 'priorityMode',
        requested: proposed.priorityMode,
        current: currentKnobs.priorityMode,
        reason: `priorityMode=${proposed.priorityMode} is not in allowed priority modes`,
        outOfBounds: true,
      });
    } else if (lowerOnlyWindow && proposed.priorityMode === 'throughput') {
      raisedDecisions.push({
        knob: 'priorityMode',
        requested: proposed.priorityMode,
        current: currentKnobs.priorityMode,
        reason: 'cut-window lower-only policy blocks switching to throughput priority',
        outOfBounds: true,
      });
    } else {
      priorityMode = proposed.priorityMode;
      adjustments.push({
        knob: 'priorityMode',
        from: currentKnobs.priorityMode,
        to: proposed.priorityMode,
        reason: 'within allowed priority modes',
      });
    }
  }

  return {
    nextKnobs: { batchCap, preflightHost, directChainEnabled, priorityMode },
    adjustments,
    raisedDecisions,
    lowerOnlyWindow,
    frozenUntil: null,
  };
}

/** OP :43 human-facing one-line summary: «자동 조정 K · 되돌림 R». */
export function formatOpCalibrationSummary(
  entries: readonly CalibrationLedgerEntry[],
  windowHours = 24, // 출처: LAND20-HOURLY-GRAPH OP :43 점검 한 줄 요약
  now = new Date(),
): string {
  const cutoffMs = now.getTime() - windowHours * MS_PER_HOUR;
  const recent = entries.filter((entry) => Date.parse(entry.at) >= cutoffMs);
  const adjusted = recent.filter((entry) => entry.kind === 'auto-adjust').length;
  const reverted = recent.filter((entry) => entry.kind === 'revert').length;
  return `자동 조정 ${adjusted} · 되돌림 ${reverted}`;
}

export async function runLandingCalibration(
  options: LandingCalibrationRunOptions,
): Promise<LandingCalibrationRunResult> {
  const now = options.now ?? new Date();
  let observation: LandingSensorObservation | undefined;
  let priorEvaluation: PriorEffectEvaluation | undefined;
  let plan: CalibrationPlan | undefined;
  let ledgerEntry: CalibrationLedgerEntry | undefined;
  let failureMessage: string | undefined;

  const inProcessHandlers: InProcessHandlerRegistry = {
    'land20-sense': async (): Promise<InProcessHandlerResult> => {
      try {
        observation = await options.observe();
        return { ok: true, outcome: 'ok', evidence: { asOf: observation.asOf, queueDepth: observation.queueDepth } };
      } catch (error) {
        failureMessage = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureMessage };
      }
    },
    'land20-evaluate-prior': async (): Promise<InProcessHandlerResult> => {
      if (!observation) return { ok: false, outcome: 'failed', error: 'missing observation' };
      const existing = readCalibrationLedger(options.ledgerPath);
      priorEvaluation = evaluatePriorCalibrationEffect(existing, observation, now);
      if (priorEvaluation.status === 'reverted' && priorEvaluation.restoredKnobs) {
        const revertEntry: CalibrationLedgerEntry = {
          id: `${options.runId}-revert`,
          at: now.toISOString(),
          kind: 'revert',
          previousKnobs: options.currentKnobs,
          nextKnobs: priorEvaluation.restoredKnobs,
          adjustments: [],
          raisedDecisions: [],
          metrics: {
            mergedPerHour: observation.mergedPerHour,
            infraRefusals: observation.infraRefusals,
            gateMedianMinutes: observation.gateMedianMinutes,
            queueDepth: observation.queueDepth,
          },
          revertedEntryId: priorEvaluation.revertedEntryId,
          ...(priorEvaluation.frozenUntil ? { frozenUntil: priorEvaluation.frozenUntil } : {}),
        };
        appendCalibrationLedger(options.ledgerPath, revertEntry);
        ledgerEntry = revertEntry;
        if (options.applyKnobs) {
          await options.applyKnobs(priorEvaluation.restoredKnobs, {
            nextKnobs: priorEvaluation.restoredKnobs,
            adjustments: [],
            raisedDecisions: [],
            lowerOnlyWindow: isLowerOnlyCutWindow(observation),
            frozenUntil: priorEvaluation.frozenUntil,
          });
        }
      }
      return { ok: true, outcome: 'ok', evidence: { status: priorEvaluation.status, frozenUntil: priorEvaluation.frozenUntil } };
    },
    'land20-compute-knobs': async (): Promise<InProcessHandlerResult> => {
      if (!observation || !priorEvaluation) {
        return { ok: false, outcome: 'failed', error: 'missing sensor or prior evaluation' };
      }
      const baseKnobs = priorEvaluation.restoredKnobs ?? options.currentKnobs;
      const proposed =
        priorEvaluation.status === 'reverted' || priorEvaluation.frozenUntil
          ? {}
          : options.proposeKnobs
            ? options.proposeKnobs(observation, baseKnobs)
            : defaultKnobProposal(observation, baseKnobs, options.bounds);
      plan = computeCalibrationPlan(baseKnobs, proposed, options.bounds, observation, priorEvaluation);
      return {
        ok: true,
        outcome: 'ok',
        evidence: {
          adjustments: plan.adjustments.length,
          raisedDecisions: plan.raisedDecisions.length,
          lowerOnlyWindow: plan.lowerOnlyWindow,
        },
      };
    },
    'land20-apply-and-record': async (): Promise<InProcessHandlerResult> => {
      if (!observation || !priorEvaluation || !plan) {
        return { ok: false, outcome: 'failed', error: 'missing calibration plan' };
      }
      for (const decision of plan.raisedDecisions) {
        if (options.raiseDecision) await options.raiseDecision(decision);
      }
      if (priorEvaluation.status !== 'reverted') {
        if (plan.adjustments.length > 0 && options.applyKnobs) {
          await options.applyKnobs(plan.nextKnobs, plan);
        }
        const entryKind: CalibrationLedgerEntry['kind'] = plan.frozenUntil
          ? 'freeze'
          : plan.adjustments.length > 0
            ? 'auto-adjust'
            : 'noop';
        ledgerEntry = {
          id: options.runId,
          at: new Date(now.getTime() + MS_PER_MINUTE).toISOString(),
          kind: entryKind,
          previousKnobs: options.currentKnobs,
          nextKnobs: plan.nextKnobs,
          adjustments: plan.adjustments,
          raisedDecisions: plan.raisedDecisions,
          metrics: {
            mergedPerHour: observation.mergedPerHour,
            infraRefusals: observation.infraRefusals,
            gateMedianMinutes: observation.gateMedianMinutes,
            queueDepth: observation.queueDepth,
          },
          ...(plan.frozenUntil ? { frozenUntil: plan.frozenUntil } : {}),
        };
        appendCalibrationLedger(options.ledgerPath, ledgerEntry);
      }
      return { ok: true, outcome: 'ok', evidence: { ledgerId: ledgerEntry?.id ?? null } };
    },
  };

  const run = await runGraph(LANDING_CALIBRATION_GRAPH_PATH, {
    runId: options.runId,
    quiet: true,
    routeGraphEvents: false,
    deps: {
      root: options.stateRoot,
      inProcessHandlers,
    },
  });

  const allEntries = readCalibrationLedger(options.ledgerPath);
  return {
    ok: run.path.at(-1) === 'done' && !failureMessage,
    path: [...run.path],
    priorEvaluation,
    plan,
    ledgerEntry,
    opSummaryLine: formatOpCalibrationSummary(allEntries, undefined, now),
    ...(failureMessage ? { error: failureMessage } : {}),
  };
}
