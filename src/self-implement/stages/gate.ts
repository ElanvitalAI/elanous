// SI-STAGE-GATE (0.4.12 P1 · W2 2a): executable `Stage<GateStageAsk, GateStageResult>` for the
// self-implement gate stage. Classifies `{ introduced: 0, timedOut: N }` as `pass` (`exit: 'done'`)
// and `{ introduced: >0 }` as `fail` (`exit: 'rework'`), emitting a serializable `StatePatch` for RunState.gate.
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export interface GateRunOutcome {
  readonly introduced: number;
  readonly timedOut?: number;
  readonly preExisting?: number;
  readonly deferredToLand?: boolean;
  readonly testStepExecuted?: boolean;
  readonly unverified?: readonly string[];
  readonly measuredFileCount?: number | null;
  readonly envDeficitKind?: string | null;
  readonly failureSummary?: string;
  readonly failedTests?: readonly string[];
}

export interface GateStageAsk {
  readonly worktreePath: string;
  readonly baseBranch?: string;
  readonly round?: number;
  readonly gateOutcome?: GateRunOutcome;
  readonly runGate?: (input: {
    readonly worktreePath: string;
    readonly baseBranch?: string;
    readonly round: number;
  }) => Promise<GateRunOutcome> | GateRunOutcome;
}

export interface GateStageResult {
  readonly stage: 'gate';
  readonly passed: boolean;
  readonly introduced: number;
  readonly timedOut: number;
  readonly preExisting: number;
  readonly deferredToLand: boolean;
  readonly testStepExecuted: boolean | null;
  readonly unverified: readonly string[];
  readonly measuredFileCount: number | null;
  readonly envDeficitKind: string | null;
  readonly reason: string;
  readonly failedTests: readonly string[];
}

export interface GateVerdictDecision {
  readonly passed: boolean;
  readonly exit: StageExit;
  readonly outcome: 'pass' | 'fail' | 'env-deficit' | 'invalid-gate-outcome';
  readonly reason: string;
  readonly unverified: readonly string[];
  readonly lastUnverifiedKey: string | null;
}

/**
 * Pure W2 2a gate classification:
 * - `envDeficitKind` present -> `needs-human` (`env-deficit`)
 * - `introduced > 0` -> `rework` (`fail`)
 * - `introduced === 0` (even when `timedOut > 0`) -> `done` (`pass`), preserving non-introduced timeout note in `unverified`
 * - negative / non-integer `introduced` or `timedOut` -> fail-closed `failed` (`invalid-gate-outcome`)
 */
export function evaluateGateVerdict(raw: GateRunOutcome): GateVerdictDecision {
  const introduced = raw.introduced;
  const timedOut = raw.timedOut ?? 0;
  if (typeof introduced !== 'number' || !Number.isSafeInteger(introduced) || introduced < 0) {
    return {
      passed: false,
      exit: 'failed',
      outcome: 'invalid-gate-outcome',
      reason: `invalid introduced count: ${String(introduced)}`,
      unverified: [],
      lastUnverifiedKey: null,
    };
  }
  if (typeof timedOut !== 'number' || !Number.isSafeInteger(timedOut) || timedOut < 0) {
    return {
      passed: false,
      exit: 'failed',
      outcome: 'invalid-gate-outcome',
      reason: `invalid timedOut count: ${String(timedOut)}`,
      unverified: [],
      lastUnverifiedKey: null,
    };
  }

  const baseUnverified = [...(raw.unverified ?? [])].map((s) => s.trim()).filter(Boolean);
  const envDeficit = typeof raw.envDeficitKind === 'string' && raw.envDeficitKind.trim()
    ? raw.envDeficitKind.trim()
    : null;

  if (envDeficit) {
    return {
      passed: false,
      exit: 'needs-human',
      outcome: 'env-deficit',
      reason: `gate environment deficit: ${envDeficit}`,
      unverified: baseUnverified,
      lastUnverifiedKey: baseUnverified.at(-1) ?? null,
    };
  }

  if (introduced > 0) {
    const detail = raw.failureSummary?.trim()
      ? `${introduced} introduced failure(s): ${raw.failureSummary.trim()}`
      : `${introduced} introduced failure(s)`;
    return {
      passed: false,
      exit: 'rework',
      outcome: 'fail',
      reason: detail,
      unverified: baseUnverified,
      lastUnverifiedKey: baseUnverified.at(-1) ?? null,
    };
  }

  const unverified = timedOut > 0 && !baseUnverified.some((u) => u.startsWith('timed-out:'))
    ? [...baseUnverified, `timed-out:${timedOut}`]
    : baseUnverified;
  const reason = raw.deferredToLand === true
    ? 'gate deferred to land with 0 introduced failures'
    : timedOut > 0
      ? `gate passed: 0 introduced failures (${timedOut} timed-out non-introduced)`
      : 'gate passed: 0 introduced failures';

  return {
    passed: true,
    exit: 'done',
    outcome: 'pass',
    reason,
    unverified,
    lastUnverifiedKey: unverified.at(-1) ?? null,
  };
}

function buildGatePatch(result: GateStageResult, lastUnverifiedKey: string | null): StatePatch {
  return [
    { op: 'set', path: ['gate', 'passed'], value: result.passed },
    { op: 'set', path: ['gate', 'deferredToLand'], value: result.deferredToLand },
    { op: 'set', path: ['gate', 'testStepExecuted'], value: result.testStepExecuted },
    { op: 'set', path: ['gate', 'unverified'], value: [...result.unverified] },
    { op: 'set', path: ['gate', 'measuredFileCount'], value: result.measuredFileCount },
    { op: 'set', path: ['gate', 'envDeficitKind'], value: result.envDeficitKind },
    { op: 'set', path: ['gate', 'lastUnverifiedKey'], value: lastUnverifiedKey },
  ];
}

/** W2 2a executable gate stage (`Stage<GateStageAsk, GateStageResult>`). */
export const runGateStage: Stage<GateStageAsk, GateStageResult> = async (
  input: StageInput<GateStageAsk>,
): Promise<StageOutput<GateStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const round = input.ask.round ?? input.prior?.impl?.round ?? 1;
  const worktreePath = input.ask.worktreePath?.trim() ?? '';

  if (!worktreePath) {
    const result: GateStageResult = {
      stage: 'gate',
      passed: false,
      introduced: 0,
      timedOut: 0,
      preExisting: 0,
      deferredToLand: false,
      testStepExecuted: false,
      unverified: [],
      measuredFileCount: null,
      envDeficitKind: null,
      reason: 'worktreePath is required for gate stage',
      failedTests: [],
    };
    return {
      exit: 'failed',
      outcome: 'invalid-worktree',
      result,
      evidence: { stage: 'gate', runId, round, error: result.reason },
      patch: buildGatePatch(result, null),
    };
  }

  let measured: GateRunOutcome;
  try {
    if (input.ask.runGate) {
      measured = await input.ask.runGate({
        worktreePath,
        ...(input.ask.baseBranch ? { baseBranch: input.ask.baseBranch } : {}),
        round,
      });
    } else if (input.ask.gateOutcome) {
      measured = input.ask.gateOutcome;
    } else {
      throw new Error('gate stage requires either runGate callback or gateOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: GateStageResult = {
      stage: 'gate',
      passed: false,
      introduced: 0,
      timedOut: 0,
      preExisting: 0,
      deferredToLand: false,
      testStepExecuted: false,
      unverified: [],
      measuredFileCount: null,
      envDeficitKind: null,
      reason,
      failedTests: [],
    };
    return {
      exit: 'failed',
      outcome: 'gate-error',
      result,
      evidence: { stage: 'gate', runId, round, worktreePath, error: reason },
      patch: buildGatePatch(result, null),
    };
  }

  const verdict = evaluateGateVerdict(measured);
  const envDeficitKind = typeof measured.envDeficitKind === 'string' && measured.envDeficitKind.trim()
    ? measured.envDeficitKind.trim()
    : null;
  const result: GateStageResult = {
    stage: 'gate',
    passed: verdict.passed,
    introduced: Number.isSafeInteger(measured.introduced) ? measured.introduced : 0,
    timedOut: Number.isSafeInteger(measured.timedOut ?? 0) ? (measured.timedOut ?? 0) : 0,
    preExisting: Number.isSafeInteger(measured.preExisting ?? 0) ? (measured.preExisting ?? 0) : 0,
    deferredToLand: measured.deferredToLand === true,
    testStepExecuted: measured.testStepExecuted ?? true,
    unverified: verdict.unverified,
    measuredFileCount: measured.measuredFileCount ?? null,
    envDeficitKind,
    reason: verdict.reason,
    failedTests: [...(measured.failedTests ?? [])],
  };

  return {
    exit: verdict.exit,
    outcome: verdict.outcome,
    result,
    evidence: {
      stage: 'gate',
      runId,
      round,
      worktreePath,
      passed: result.passed,
      introduced: result.introduced,
      timedOut: result.timedOut,
      preExisting: result.preExisting,
      unverified: result.unverified,
      reason: result.reason,
    },
    patch: buildGatePatch(result, verdict.lastUnverifiedKey),
  };
};
