// SI-STAGE-MAINSYNC-REGATE (0.4.12 P1 · W3 3c): executable `Stage` implementations for the
// self-implement `main-sync` and post-sync `regate` stages.
// Routes `llm-resolved` / `merged` / `deterministic-resolved` -> `regate`, `up-to-date` -> `open-pr`,
// and `conflict-unresolved` / `default-branch-unresolved` -> `needs-human` (`merge-conflict`).
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export type MainSyncStatus =
  | 'up-to-date'
  | 'merged'
  | 'llm-resolved'
  | 'deterministic-resolved'
  | 'conflict-unresolved'
  | 'default-branch-unresolved'
  | 'error'
  | 'interrupted';

export interface MainSyncRunOutcome {
  readonly status: MainSyncStatus;
  readonly mergeTarget?: string | null;
  readonly preSyncCommit?: string | null;
  readonly conflictFiles?: readonly string[];
  readonly harvestable?: boolean;
  readonly reason?: string;
}

export interface MainSyncStageAsk {
  readonly worktreePath: string;
  readonly mergeTarget?: string;
  readonly preSyncCommit?: string | null;
  readonly syncOutcome?: MainSyncRunOutcome;
  readonly runMainSync?: (input: {
    readonly worktreePath: string;
    readonly mergeTarget?: string;
  }) => Promise<MainSyncRunOutcome> | MainSyncRunOutcome;
}

export interface MainSyncStageResult {
  readonly stage: 'main-sync';
  readonly status: MainSyncStatus;
  readonly mergeTarget: string | null;
  readonly preSyncCommit: string | null;
  readonly needsRegate: boolean;
  readonly harvestable: boolean;
  readonly conflictFiles: readonly string[];
  readonly reason: string;
}

export interface MainSyncClassification {
  readonly exit: StageExit;
  readonly outcome: 'regate' | 'open-pr' | 'merge-conflict';
  readonly needsRegate: boolean;
  readonly reason: string;
}

/**
 * Pure W3 3c main-sync classification:
 * - `llm-resolved` | `merged` | `deterministic-resolved` -> `done` (`outcome: 'regate'`)
 * - `up-to-date` -> `done` (`outcome: 'open-pr'`)
 * - `conflict-unresolved` | `default-branch-unresolved` -> `needs-human` (`outcome: 'merge-conflict'`)
 * - `error` | `interrupted` -> `needs-human` when `harvestable`, else `failed` (`outcome: 'merge-conflict'`)
 */
export function evaluateMainSyncOutcome(raw: MainSyncRunOutcome): MainSyncClassification {
  const detail = raw.reason?.trim();
  switch (raw.status) {
    case 'llm-resolved':
    case 'merged':
    case 'deterministic-resolved':
      return {
        exit: 'done',
        outcome: 'regate',
        needsRegate: true,
        reason: detail || `main-sync ${raw.status}; post-sync regate required`,
      };
    case 'up-to-date':
      return {
        exit: 'done',
        outcome: 'open-pr',
        needsRegate: false,
        reason: detail || 'branch already up to date with merge target',
      };
    case 'conflict-unresolved':
    case 'default-branch-unresolved':
      return {
        exit: 'needs-human',
        outcome: 'merge-conflict',
        needsRegate: false,
        reason: detail || `pre-PR main sync ${raw.status}`,
      };
    case 'error':
    case 'interrupted':
      return {
        exit: raw.harvestable === true ? 'needs-human' : 'failed',
        outcome: 'merge-conflict',
        needsRegate: false,
        reason: detail || `pre-PR main sync ${raw.status}`,
      };
  }
}

function buildMainSyncPatch(result: MainSyncStageResult): StatePatch {
  return [
    { op: 'set', path: ['land', 'resolvedBase'], value: result.mergeTarget },
    { op: 'set', path: ['land', 'finishedImplementationAtMainSync'], value: true },
    { op: 'set', path: ['land', 'preSyncCommit'], value: result.preSyncCommit },
  ];
}

/** W3 3c executable main-sync stage (`Stage<MainSyncStageAsk, MainSyncStageResult>`). */
export const runMainSyncStage: Stage<MainSyncStageAsk, MainSyncStageResult> = async (
  input: StageInput<MainSyncStageAsk>,
): Promise<StageOutput<MainSyncStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const worktreePath = input.ask.worktreePath?.trim() ?? '';
  const fallbackTarget = input.ask.mergeTarget?.trim() || input.prior?.land?.resolvedBase || null;
  const fallbackPreSync = input.ask.preSyncCommit !== undefined
    ? input.ask.preSyncCommit
    : (input.prior?.land?.preSyncCommit ?? null);

  if (!worktreePath) {
    const result: MainSyncStageResult = {
      stage: 'main-sync',
      status: 'error',
      mergeTarget: fallbackTarget,
      preSyncCommit: fallbackPreSync,
      needsRegate: false,
      harvestable: false,
      conflictFiles: [],
      reason: 'worktreePath is required for main-sync stage',
    };
    return {
      exit: 'failed',
      outcome: 'invalid-worktree',
      result,
      evidence: { stage: 'main-sync', runId, error: result.reason },
      patch: buildMainSyncPatch(result),
    };
  }

  let measured: MainSyncRunOutcome;
  try {
    if (input.ask.runMainSync) {
      measured = await input.ask.runMainSync({
        worktreePath,
        ...(input.ask.mergeTarget ? { mergeTarget: input.ask.mergeTarget } : {}),
      });
    } else if (input.ask.syncOutcome) {
      measured = input.ask.syncOutcome;
    } else {
      throw new Error('main-sync stage requires either runMainSync callback or syncOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: MainSyncStageResult = {
      stage: 'main-sync',
      status: 'interrupted',
      mergeTarget: fallbackTarget,
      preSyncCommit: fallbackPreSync,
      needsRegate: false,
      harvestable: false,
      conflictFiles: [],
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'merge-conflict',
      result,
      evidence: { stage: 'main-sync', runId, worktreePath, error: reason },
      patch: buildMainSyncPatch(result),
    };
  }

  const classified = evaluateMainSyncOutcome(measured);
  const mergeTarget = measured.mergeTarget !== undefined ? (measured.mergeTarget?.trim() || null) : fallbackTarget;
  const preSyncCommit = measured.preSyncCommit !== undefined ? (measured.preSyncCommit?.trim() || null) : fallbackPreSync;
  const result: MainSyncStageResult = {
    stage: 'main-sync',
    status: measured.status,
    mergeTarget,
    preSyncCommit,
    needsRegate: classified.needsRegate,
    harvestable: measured.harvestable === true,
    conflictFiles: [...(measured.conflictFiles ?? [])],
    reason: classified.reason,
  };

  return {
    exit: classified.exit,
    outcome: classified.outcome,
    result,
    evidence: {
      stage: 'main-sync',
      runId,
      worktreePath,
      status: result.status,
      mergeTarget: result.mergeTarget,
      preSyncCommit: result.preSyncCommit,
      needsRegate: result.needsRegate,
      harvestable: result.harvestable,
      conflictFileCount: result.conflictFiles.length,
      reason: result.reason,
    },
    patch: buildMainSyncPatch(result),
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Post-sync Regate stage (W3 3c)
// ─────────────────────────────────────────────────────────────────────────────

export interface RegateRunOutcome {
  readonly passed: boolean;
  readonly deferredToLand?: boolean;
  readonly syncStatus?: 'merged' | 'llm-resolved' | 'deterministic-resolved';
  readonly timeoutOnly?: boolean;
  readonly humanApprovedOnTimeout?: boolean;
  readonly exempted?: boolean;
  readonly exemptionWithheld?: boolean;
  readonly unverified?: readonly string[];
  readonly measuredFileCount?: number | null;
  readonly envDeficitKind?: string | null;
  readonly reason?: string;
}

export interface RegateStageAsk {
  readonly worktreePath: string;
  readonly round?: number;
  readonly regateOutcome?: RegateRunOutcome;
  readonly runRegate?: (input: {
    readonly worktreePath: string;
    readonly round: number;
  }) => Promise<RegateRunOutcome> | RegateRunOutcome;
}

export interface RegateStageResult {
  readonly stage: 'regate';
  readonly passed: boolean;
  readonly deferredToLand: boolean;
  readonly timeoutOnly: boolean;
  readonly exempted: boolean;
  readonly exemptionWithheld: boolean;
  readonly unverified: readonly string[];
  readonly measuredFileCount: number | null;
  readonly envDeficitKind: string | null;
  readonly reason: string;
}

export interface RegateClassification {
  readonly exit: StageExit;
  readonly outcome: 'open-pr' | 'gate-failed' | 'needs-human';
  readonly reason: string;
}

/**
 * Pure W3 3c post-sync regate classification:
 * - `deferredToLand` or `passed` -> `done` (`outcome: 'open-pr'`)
 * - `!passed && timeoutOnly`: if `humanApprovedOnTimeout` -> `done` (`open-pr`), else `needs-human` (`needs-human`)
 * - `!passed && exempted && !exemptionWithheld` -> `done` (`outcome: 'open-pr'`)
 * - otherwise -> `failed` (`outcome: 'gate-failed'`)
 */
export function evaluateRegateOutcome(raw: RegateRunOutcome): RegateClassification {
  const detail = raw.reason?.trim();
  if (raw.deferredToLand === true) {
    return { exit: 'done', outcome: 'open-pr', reason: detail || 'post-sync regate deferred to landing merge train' };
  }
  if (raw.passed) {
    return { exit: 'done', outcome: 'open-pr', reason: detail || 'post-sync regate passed' };
  }
  if (raw.timeoutOnly === true) {
    return raw.humanApprovedOnTimeout === true
      ? { exit: 'done', outcome: 'open-pr', reason: detail || 'post-sync regate timeout-only approved by human' }
      : { exit: 'needs-human', outcome: 'needs-human', reason: detail || 'post-sync regate timeout-only requires human review' };
  }
  if (raw.exempted === true && raw.exemptionWithheld !== true) {
    return { exit: 'done', outcome: 'open-pr', reason: detail || 'post-sync regate failure exempted as preexisting' };
  }
  const defaultReason = raw.exemptionWithheld
    ? 'gate failed after main-sync (conflict-resolved exemption withheld)'
    : raw.syncStatus === 'llm-resolved'
      ? 'gate failed after main-sync (conflict-resolved integration break)'
      : 'gate failed after main-sync (clean-merge integration break)';
  return { exit: 'failed', outcome: 'gate-failed', reason: detail || defaultReason };
}

function buildRegatePatch(result: RegateStageResult): StatePatch {
  return [
    { op: 'set', path: ['gate', 'passed'], value: result.passed },
    { op: 'set', path: ['gate', 'deferredToLand'], value: result.deferredToLand },
    { op: 'set', path: ['gate', 'testStepExecuted'], value: !result.deferredToLand },
    { op: 'set', path: ['gate', 'unverified'], value: [...result.unverified] },
    { op: 'set', path: ['gate', 'measuredFileCount'], value: result.measuredFileCount },
    { op: 'set', path: ['gate', 'envDeficitKind'], value: result.envDeficitKind },
    { op: 'set', path: ['gate', 'lastUnverifiedKey'], value: result.unverified.at(-1) ?? null },
  ];
}

/** W3 3c executable post-sync regate stage (`Stage<RegateStageAsk, RegateStageResult>`). */
export const runRegateStage: Stage<RegateStageAsk, RegateStageResult> = async (
  input: StageInput<RegateStageAsk>,
): Promise<StageOutput<RegateStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const round = input.ask.round ?? input.prior?.impl?.round ?? 0;
  const worktreePath = input.ask.worktreePath?.trim() ?? '';

  if (!worktreePath) {
    const result: RegateStageResult = {
      stage: 'regate',
      passed: false,
      deferredToLand: false,
      timeoutOnly: false,
      exempted: false,
      exemptionWithheld: false,
      unverified: [],
      measuredFileCount: null,
      envDeficitKind: null,
      reason: 'worktreePath is required for regate stage',
    };
    return {
      exit: 'failed',
      outcome: 'invalid-worktree',
      result,
      evidence: { stage: 'regate', runId, round, error: result.reason },
      patch: buildRegatePatch(result),
    };
  }

  let measured: RegateRunOutcome;
  try {
    if (input.ask.runRegate) {
      measured = await input.ask.runRegate({ worktreePath, round });
    } else if (input.ask.regateOutcome) {
      measured = input.ask.regateOutcome;
    } else {
      throw new Error('regate stage requires either runRegate callback or regateOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: RegateStageResult = {
      stage: 'regate',
      passed: false,
      deferredToLand: false,
      timeoutOnly: false,
      exempted: false,
      exemptionWithheld: false,
      unverified: [],
      measuredFileCount: null,
      envDeficitKind: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'gate-failed',
      result,
      evidence: { stage: 'regate', runId, round, worktreePath, error: reason },
      patch: buildRegatePatch(result),
    };
  }

  const classified = evaluateRegateOutcome(measured);
  const unverified = [...(measured.unverified ?? [])].map((s) => s.trim()).filter(Boolean);
  const result: RegateStageResult = {
    stage: 'regate',
    passed: measured.passed,
    deferredToLand: measured.deferredToLand === true,
    timeoutOnly: measured.timeoutOnly === true,
    exempted: measured.exempted === true,
    exemptionWithheld: measured.exemptionWithheld === true,
    unverified,
    measuredFileCount: measured.measuredFileCount ?? null,
    envDeficitKind: measured.envDeficitKind?.trim() || null,
    reason: classified.reason,
  };

  return {
    exit: classified.exit,
    outcome: classified.outcome,
    result,
    evidence: {
      stage: 'regate',
      runId,
      round,
      worktreePath,
      passed: result.passed,
      deferredToLand: result.deferredToLand,
      timeoutOnly: result.timeoutOnly,
      exempted: result.exempted,
      exemptionWithheld: result.exemptionWithheld,
      reason: result.reason,
    },
    patch: buildRegatePatch(result),
  };
};
