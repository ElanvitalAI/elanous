// SI-STAGE-OPENPR-MERGE (0.4.12 P1 · W3 3d): executable `Stage` implementations for the
// self-implement `open-pr` and `merge` stages, including `freeze -> hold` (`needs-human`) and
// serializable `StatePatch` updates on `RunState.land`.
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export interface OpenPrRunOutcome {
  readonly opened: boolean;
  readonly prNumber?: number | null;
  readonly prUrl?: string | null;
  readonly worktreeOnly?: boolean;
  readonly prDeclined?: boolean;
  readonly canAutoMerge?: boolean;
  readonly mergeByHost?: boolean;
  readonly hasMergeSeam?: boolean;
  readonly deferredToLand?: boolean;
  readonly releaseHoldPath?: string | null;
  readonly releasePathInspectionError?: string | null;
  readonly prAttributionMismatch?: boolean;
  readonly reason?: string;
}

export interface OpenPrStageAsk {
  readonly worktreePath: string;
  readonly branch: string;
  readonly openPrOutcome?: OpenPrRunOutcome;
  readonly runOpenPr?: (input: {
    readonly worktreePath: string;
    readonly branch: string;
  }) => Promise<OpenPrRunOutcome> | OpenPrRunOutcome;
}

export interface OpenPrStageResult {
  readonly stage: 'open-pr';
  readonly opened: boolean;
  readonly prNumber: number | null;
  readonly prUrl: string | null;
  readonly canAutoMerge: boolean;
  readonly prAttributionMismatch: boolean;
  readonly releaseHoldPath: string | null;
  readonly reason: string;
}

export interface OpenPrClassification {
  readonly exit: StageExit;
  readonly outcome: 'merge' | 'pr-opened' | 'pr-declined' | 'worktree-completed' | 'open-pr-failed';
  readonly reason: string;
}

/**
 * Pure W3 3d open-pr classification:
 * - `worktreeOnly` -> `done` (`worktree-completed`)
 * - `prDeclined` -> `needs-human` (`pr-declined`)
 * - `!opened` -> `failed` (`open-pr-failed`)
 * - `releaseHoldPath` or `releasePathInspectionError` -> `needs-human` (`pr-opened`, OP approval hold)
 * - `deferredToLand` -> `done` (`pr-opened`)
 * - `canAutoMerge && (hasMergeSeam || mergeByHost)` -> `done` (`merge`)
 * - otherwise -> `done` (`pr-opened`)
 */
export function evaluateOpenPrOutcome(raw: OpenPrRunOutcome): OpenPrClassification {
  const detail = raw.reason?.trim();
  if (raw.worktreeOnly === true) {
    return {
      exit: 'done',
      outcome: 'worktree-completed',
      reason: detail || 'worktree-only completion: PR creation skipped',
    };
  }
  if (raw.prDeclined === true) {
    return {
      exit: 'needs-human',
      outcome: 'pr-declined',
      reason: detail || 'PR creation declined (fail-closed)',
    };
  }
  if (!raw.opened) {
    return {
      exit: 'failed',
      outcome: 'open-pr-failed',
      reason: detail || 'PR creation failed',
    };
  }
  const holdPath = raw.releaseHoldPath?.trim();
  if (holdPath) {
    return {
      exit: 'needs-human',
      outcome: 'pr-opened',
      reason: detail || `OP approval required: ${holdPath}`,
    };
  }
  const inspectErr = raw.releasePathInspectionError?.trim();
  if (inspectErr) {
    return {
      exit: 'needs-human',
      outcome: 'pr-opened',
      reason: detail || `release-path-inspection-failed: ${inspectErr}`,
    };
  }
  if (raw.deferredToLand === true) {
    return {
      exit: 'done',
      outcome: 'pr-opened',
      reason: detail || 'PR opened with gate deferred to landing merge train',
    };
  }
  if (raw.canAutoMerge === true && (raw.hasMergeSeam === true || raw.mergeByHost === true)) {
    return {
      exit: 'done',
      outcome: 'merge',
      reason: detail || 'PR opened and authorized for merge stage',
    };
  }
  return {
    exit: 'done',
    outcome: 'pr-opened',
    reason: detail || 'PR opened awaiting human review',
  };
}

function buildOpenPrPatch(
  result: OpenPrStageResult,
  openPrInvoked: boolean,
  priorLand: StageInput<OpenPrStageAsk>['prior']['land'] | undefined,
): StatePatch {
  return [
    { op: 'set', path: ['land', 'openPrInvoked'], value: openPrInvoked || (priorLand?.openPrInvoked ?? false) },
    { op: 'set', path: ['land', 'capturedPrNumber'], value: result.prNumber ?? priorLand?.capturedPrNumber ?? null },
    { op: 'set', path: ['land', 'prAttributionMismatch'], value: result.prAttributionMismatch },
    { op: 'set', path: ['land', 'autoMergeAuthorizedBeforeSync'], value: result.canAutoMerge || (priorLand?.autoMergeAuthorizedBeforeSync ?? false) },
  ];
}

/** W3 3d executable open-pr stage (`Stage<OpenPrStageAsk, OpenPrStageResult>`). */
export const runOpenPrStage: Stage<OpenPrStageAsk, OpenPrStageResult> = async (
  input: StageInput<OpenPrStageAsk>,
): Promise<StageOutput<OpenPrStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const worktreePath = input.ask.worktreePath?.trim() ?? '';
  const branch = input.ask.branch?.trim() ?? '';

  if (!worktreePath || !branch) {
    const reason = !worktreePath
      ? 'worktreePath is required for open-pr stage'
      : 'branch is required for open-pr stage';
    const result: OpenPrStageResult = {
      stage: 'open-pr',
      opened: false,
      prNumber: null,
      prUrl: null,
      canAutoMerge: false,
      prAttributionMismatch: false,
      releaseHoldPath: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: !worktreePath ? 'invalid-worktree' : 'invalid-branch',
      result,
      evidence: { stage: 'open-pr', runId, error: reason },
      patch: buildOpenPrPatch(result, false, input.prior?.land),
    };
  }

  let measured: OpenPrRunOutcome;
  try {
    if (input.ask.runOpenPr) {
      measured = await input.ask.runOpenPr({ worktreePath, branch });
    } else if (input.ask.openPrOutcome) {
      measured = input.ask.openPrOutcome;
    } else {
      throw new Error('open-pr stage requires either runOpenPr callback or openPrOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: OpenPrStageResult = {
      stage: 'open-pr',
      opened: false,
      prNumber: null,
      prUrl: null,
      canAutoMerge: false,
      prAttributionMismatch: false,
      releaseHoldPath: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'open-pr-failed',
      result,
      evidence: { stage: 'open-pr', runId, worktreePath, branch, error: reason },
      patch: buildOpenPrPatch(result, true, input.prior?.land),
    };
  }

  const classified = evaluateOpenPrOutcome(measured);
  const prNumber = typeof measured.prNumber === 'number' && Number.isSafeInteger(measured.prNumber)
    ? measured.prNumber
    : null;
  const result: OpenPrStageResult = {
    stage: 'open-pr',
    opened: measured.opened,
    prNumber,
    prUrl: measured.prUrl?.trim() || null,
    canAutoMerge: measured.canAutoMerge === true,
    prAttributionMismatch: measured.prAttributionMismatch === true,
    releaseHoldPath: measured.releaseHoldPath?.trim() || null,
    reason: classified.reason,
  };

  return {
    exit: classified.exit,
    outcome: classified.outcome,
    result,
    evidence: {
      stage: 'open-pr',
      runId,
      worktreePath,
      branch,
      opened: result.opened,
      prNumber: result.prNumber,
      prUrl: result.prUrl,
      canAutoMerge: result.canAutoMerge,
      prAttributionMismatch: result.prAttributionMismatch,
      releaseHoldPath: result.releaseHoldPath,
      reason: result.reason,
    },
    patch: buildOpenPrPatch(result, !measured.worktreeOnly && !measured.prDeclined, input.prior?.land),
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Merge stage (W3 3d · freeze -> hold)
// ─────────────────────────────────────────────────────────────────────────────

export interface MergeRunOutcome {
  readonly merged: boolean;
  readonly frozen?: boolean;
  readonly freezeReason?: string | null;
  readonly mergeByHost?: boolean;
  readonly guardBlocked?: boolean;
  readonly guardReason?: string | null;
  readonly headCommit?: string | null;
  readonly reason?: string;
}

export interface MergeStageAsk {
  readonly worktreePath: string;
  readonly prNumber: number;
  readonly prUrl?: string | null;
  readonly mergeOutcome?: MergeRunOutcome;
  readonly runMerge?: (input: {
    readonly worktreePath: string;
    readonly prNumber: number;
  }) => Promise<MergeRunOutcome> | MergeRunOutcome;
}

export interface MergeStageResult {
  readonly stage: 'merge';
  readonly prNumber: number | null;
  readonly prUrl: string | null;
  readonly merged: boolean;
  readonly frozen: boolean;
  readonly mergeByHost: boolean;
  readonly guardBlocked: boolean;
  readonly headCommit: string | null;
  readonly reason: string;
}

export interface MergeClassification {
  readonly exit: StageExit;
  readonly outcome: 'merged' | 'merge-ready' | 'hold' | 'pr-opened';
  readonly reason: string;
}

/**
 * Pure W3 3d merge classification:
 * - `frozen` (release freeze active) -> `needs-human` (`outcome: 'hold'`)
 * - `guardBlocked` (head pin / docs deletion guard) -> `needs-human` (`outcome: 'pr-opened'`)
 * - `mergeByHost` -> `done` (`outcome: 'merge-ready'`)
 * - `merged` -> `done` (`outcome: 'merged'`)
 * - otherwise (merge attempt failed) -> `needs-human` (`outcome: 'pr-opened'`)
 */
export function evaluateMergeOutcome(raw: MergeRunOutcome): MergeClassification {
  const detail = raw.reason?.trim();
  if (raw.frozen === true) {
    const freezeDetail = raw.freezeReason?.trim() || detail || 'release freeze active — merge held';
    return {
      exit: 'needs-human',
      outcome: 'hold',
      reason: freezeDetail,
    };
  }
  if (raw.guardBlocked === true) {
    const guardDetail = raw.guardReason?.trim() || detail || 'automatic merge blocked by safety guard';
    return {
      exit: 'needs-human',
      outcome: 'pr-opened',
      reason: guardDetail,
    };
  }
  if (raw.mergeByHost === true) {
    return {
      exit: 'done',
      outcome: 'merge-ready',
      reason: detail || 'PR verified and handed off to host merge train',
    };
  }
  if (raw.merged) {
    return {
      exit: 'done',
      outcome: 'merged',
      reason: detail || 'PR merged cleanly',
    };
  }
  return {
    exit: 'needs-human',
    outcome: 'pr-opened',
    reason: detail || 'merge attempt failed — PR left open for human review',
  };
}

function buildMergePatch(
  result: MergeStageResult,
  priorLand: StageInput<MergeStageAsk>['prior']['land'] | undefined,
): StatePatch {
  return [
    { op: 'set', path: ['land', 'capturedPrNumber'], value: result.prNumber ?? priorLand?.capturedPrNumber ?? null },
    { op: 'set', path: ['land', 'mergeApprovalReceived'], value: result.merged || result.mergeByHost || (priorLand?.mergeApprovalReceived ?? false) },
  ];
}

/** W3 3d executable merge stage (`Stage<MergeStageAsk, MergeStageResult>`). */
export const runMergeStage: Stage<MergeStageAsk, MergeStageResult> = async (
  input: StageInput<MergeStageAsk>,
): Promise<StageOutput<MergeStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const worktreePath = input.ask.worktreePath?.trim() ?? '';
  const prNumber = input.ask.prNumber;
  const prUrl = input.ask.prUrl?.trim() || null;

  if (!worktreePath || !Number.isSafeInteger(prNumber) || prNumber <= 0) {
    const reason = !worktreePath
      ? 'worktreePath is required for merge stage'
      : `invalid prNumber for merge stage: ${String(prNumber)}`;
    const result: MergeStageResult = {
      stage: 'merge',
      prNumber: Number.isSafeInteger(prNumber) && prNumber > 0 ? prNumber : null,
      prUrl,
      merged: false,
      frozen: false,
      mergeByHost: false,
      guardBlocked: false,
      headCommit: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: !worktreePath ? 'invalid-worktree' : 'invalid-pr-number',
      result,
      evidence: { stage: 'merge', runId, error: reason },
      patch: buildMergePatch(result, input.prior?.land),
    };
  }

  let measured: MergeRunOutcome;
  try {
    if (input.ask.runMerge) {
      measured = await input.ask.runMerge({ worktreePath, prNumber });
    } else if (input.ask.mergeOutcome) {
      measured = input.ask.mergeOutcome;
    } else {
      throw new Error('merge stage requires either runMerge callback or mergeOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: MergeStageResult = {
      stage: 'merge',
      prNumber,
      prUrl,
      merged: false,
      frozen: false,
      mergeByHost: false,
      guardBlocked: false,
      headCommit: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'merge-error',
      result,
      evidence: { stage: 'merge', runId, worktreePath, prNumber, error: reason },
      patch: buildMergePatch(result, input.prior?.land),
    };
  }

  const classified = evaluateMergeOutcome(measured);
  const result: MergeStageResult = {
    stage: 'merge',
    prNumber,
    prUrl,
    merged: measured.merged && !measured.frozen && !measured.guardBlocked,
    frozen: measured.frozen === true,
    mergeByHost: measured.mergeByHost === true && !measured.frozen && !measured.guardBlocked,
    guardBlocked: measured.guardBlocked === true,
    headCommit: measured.headCommit?.trim() || null,
    reason: classified.reason,
  };

  return {
    exit: classified.exit,
    outcome: classified.outcome,
    result,
    evidence: {
      stage: 'merge',
      runId,
      worktreePath,
      prNumber,
      prUrl,
      merged: result.merged,
      frozen: result.frozen,
      mergeByHost: result.mergeByHost,
      guardBlocked: result.guardBlocked,
      headCommit: result.headCommit,
      reason: result.reason,
    },
    patch: buildMergePatch(result, input.prior?.land),
  };
};
