// SI-STAGE-IMPLEMENT (0.4.12 P1 · W3 3a): executable `Stage<ImplementStageAsk, ImplementStageResult>`
// for the self-implement coding stage. Handles rework child-provider reselection (`reselectChildForRework`),
// goal-only rework tracking, termination classification, and emits a serializable `StatePatch` for `RunState.impl`.
import type { ChildLlmSelection } from '../../agent/run-context.js';
import type { EscalateTier } from '../rework-policy.js';
import {
  reselectChildForRework,
  type ProviderAvailability,
  type ReworkChildProviderDecision,
} from '../rework-child-provider.js';
import type { ChildLlmReselection } from './context.js';
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export type ImplementTermination =
  | 'completed'
  | 'aborted'
  | 'timed-out'
  | 'soft-stopped'
  | 'parked'
  | 'no-changes';

export interface ImplementRunOutcome {
  readonly ok: boolean;
  readonly summary: string;
  readonly toolCalls?: number | null;
  readonly changedFiles?: readonly string[];
  readonly termination?: ImplementTermination;
  readonly providerError?: string | null;
  readonly credentialFailure?: boolean;
}

export interface ReworkProviderCheckInput {
  readonly grokQuota: 'usable' | 'exhausted' | 'unknown';
  readonly grokCredential: ProviderAvailability;
  readonly alternate?: ChildLlmSelection;
  readonly alternateCredential: ProviderAvailability;
  readonly alternateQuotaExhausted?: boolean;
}

export interface ImplementStageAsk {
  readonly worktreePath: string;
  readonly goal: string;
  readonly round?: number;
  readonly reworkNote?: string;
  readonly goalOnlyRework?: boolean;
  readonly requireChanges?: boolean;
  readonly childLlm?: ChildLlmSelection | null;
  readonly escalateTier?: EscalateTier;
  readonly reworkProviderCheck?: ReworkProviderCheckInput;
  readonly implementOutcome?: ImplementRunOutcome;
  readonly runImplement?: (input: {
    readonly worktreePath: string;
    readonly goal: string;
    readonly round: number;
    readonly reworkNote?: string;
    readonly goalOnlyRework: boolean;
    readonly childLlm: ChildLlmSelection | null;
    readonly escalateTier: EscalateTier;
  }) => Promise<ImplementRunOutcome> | ImplementRunOutcome;
}

export interface ImplementStageResult {
  readonly stage: 'implement';
  readonly round: number;
  readonly ok: boolean;
  readonly summary: string;
  readonly toolCalls: number | null;
  readonly changedFiles: readonly string[];
  readonly termination: ImplementTermination;
  readonly goalOnlyReworkUsed: boolean;
  readonly childLlm: ChildLlmSelection | null;
  readonly childLlmReselected: boolean;
  readonly childLlmReselections: readonly ChildLlmReselection[];
  readonly escalateTier: EscalateTier;
  readonly providerError: string | null;
  readonly credentialFailure: boolean;
  readonly reason: string;
}

export interface ImplementOutcomeClassification {
  readonly exit: StageExit;
  readonly outcome:
    | 'continue'
    | 'rework'
    | 'no-changes'
    | 'aborted'
    | 'timed-out'
    | 'soft-stopped'
    | 'parked'
    | 'credential-failure'
    | 'provider-error';
  readonly termination: ImplementTermination;
  readonly reason: string;
}

/**
 * Pure W3 3a implementation-outcome classifier:
 * - `credentialFailure` -> `needs-human` (`credential-failure`)
 * - explicit `parked` -> `needs-human` (`parked`)
 * - `aborted` | `timed-out` | `soft-stopped` -> `failed`
 * - `ok === false` with `providerError` -> `failed` (`provider-error`); otherwise `rework`
 * - `ok === true` with `termination === 'no-changes'` (or `requireChanges && changedFiles.length === 0`) -> `needs-human` (`no-changes`)
 * - `ok === true` -> `done` (`continue`)
 */
export function evaluateImplementOutcome(
  raw: ImplementRunOutcome,
  options?: { readonly requireChanges?: boolean },
): ImplementOutcomeClassification {
  const summary = raw.summary?.trim() ?? '';
  const providerError = raw.providerError?.trim() || null;

  if (raw.credentialFailure === true) {
    return {
      exit: 'needs-human',
      outcome: 'credential-failure',
      termination: raw.termination ?? 'parked',
      reason: providerError ?? (summary || 'implementation blocked by credential failure'),
    };
  }

  if (raw.termination === 'parked') {
    return {
      exit: 'needs-human',
      outcome: 'parked',
      termination: 'parked',
      reason: summary || 'implementation parked awaiting human action',
    };
  }

  if (raw.termination === 'aborted' || raw.termination === 'timed-out' || raw.termination === 'soft-stopped') {
    return {
      exit: 'failed',
      outcome: raw.termination,
      termination: raw.termination,
      reason: summary || `implementation ${raw.termination}`,
    };
  }

  if (!raw.ok) {
    if (providerError) {
      return {
        exit: 'failed',
        outcome: 'provider-error',
        termination: raw.termination ?? 'aborted',
        reason: providerError,
      };
    }
    return {
      exit: 'rework',
      outcome: 'rework',
      termination: raw.termination ?? 'completed',
      reason: summary || 'implementation failed and requires rework',
    };
  }

  const changedFiles = raw.changedFiles ?? [];
  if (raw.termination === 'no-changes' || (options?.requireChanges === true && changedFiles.length === 0)) {
    return {
      exit: 'needs-human',
      outcome: 'no-changes',
      termination: 'no-changes',
      reason: summary || 'implementation completed with no file changes',
    };
  }

  return {
    exit: 'done',
    outcome: 'continue',
    termination: 'completed',
    reason: summary || 'implementation completed',
  };
}

function buildImplementPatch(result: ImplementStageResult): StatePatch {
  return [
    { op: 'set', path: ['impl', 'round'], value: result.round },
    { op: 'set', path: ['impl', 'ok'], value: result.ok },
    { op: 'set', path: ['impl', 'summary'], value: result.summary },
    { op: 'set', path: ['impl', 'toolCalls'], value: result.toolCalls },
    { op: 'set', path: ['impl', 'goalOnlyReworkUsed'], value: result.goalOnlyReworkUsed },
    { op: 'set', path: ['impl', 'childLlm'], value: result.childLlm },
    { op: 'set', path: ['impl', 'childLlmReselections'], value: [...result.childLlmReselections] },
  ];
}

/** W3 3a executable implementation stage (`Stage<ImplementStageAsk, ImplementStageResult>`). */
export const runImplementStage: Stage<ImplementStageAsk, ImplementStageResult> = async (
  input: StageInput<ImplementStageAsk>,
): Promise<StageOutput<ImplementStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const priorImpl = input.prior?.impl;
  const round = input.ask.round ?? priorImpl?.round ?? 0;
  const worktreePath = input.ask.worktreePath?.trim() ?? '';
  const goal = input.ask.goal?.trim() ?? '';
  const escalateTier: EscalateTier = input.ask.escalateTier ?? 'none';
  const priorGoalOnlyUsed = priorImpl?.goalOnlyReworkUsed ?? false;
  const goalOnlyReworkUsed = priorGoalOnlyUsed || input.ask.goalOnlyRework === true;
  const priorReselections: ChildLlmReselection[] = [...(priorImpl?.childLlmReselections ?? [])];

  let activeChildLlm: ChildLlmSelection | null = input.ask.childLlm !== undefined
    ? input.ask.childLlm
    : (priorImpl?.childLlm ?? null);
  let childLlmReselected = false;
  const childLlmReselections: ChildLlmReselection[] = [...priorReselections];

  if (!Number.isSafeInteger(round) || round < 0) {
    const result: ImplementStageResult = {
      stage: 'implement',
      round: 0,
      ok: false,
      summary: `invalid round: ${String(round)}`,
      toolCalls: null,
      changedFiles: [],
      termination: 'aborted',
      goalOnlyReworkUsed: priorGoalOnlyUsed,
      childLlm: activeChildLlm,
      childLlmReselected: false,
      childLlmReselections,
      escalateTier,
      providerError: null,
      credentialFailure: false,
      reason: `invalid round: ${String(round)}`,
    };
    return {
      exit: 'failed',
      outcome: 'invalid-round',
      result,
      evidence: { stage: 'implement', runId, round, error: result.reason },
      patch: buildImplementPatch(result),
    };
  }

  if (!worktreePath || !goal) {
    const reason = !worktreePath
      ? 'worktreePath is required for implement stage'
      : 'goal is required for implement stage';
    const result: ImplementStageResult = {
      stage: 'implement',
      round,
      ok: false,
      summary: reason,
      toolCalls: null,
      changedFiles: [],
      termination: 'aborted',
      goalOnlyReworkUsed,
      childLlm: activeChildLlm,
      childLlmReselected: false,
      childLlmReselections,
      escalateTier,
      providerError: null,
      credentialFailure: false,
      reason,
    };
    return {
      exit: 'failed',
      outcome: !worktreePath ? 'invalid-worktree' : 'invalid-goal',
      result,
      evidence: { stage: 'implement', runId, round, error: reason },
      patch: buildImplementPatch(result),
    };
  }

  let providerDecision: ReworkChildProviderDecision | undefined;
  if (round > 0 && activeChildLlm && input.ask.reworkProviderCheck) {
    providerDecision = reselectChildForRework({
      current: activeChildLlm,
      grokQuota: input.ask.reworkProviderCheck.grokQuota,
      grokCredential: input.ask.reworkProviderCheck.grokCredential,
      ...(input.ask.reworkProviderCheck.alternate ? { alternate: input.ask.reworkProviderCheck.alternate } : {}),
      alternateCredential: input.ask.reworkProviderCheck.alternateCredential,
      ...(input.ask.reworkProviderCheck.alternateQuotaExhausted !== undefined
        ? { alternateQuotaExhausted: input.ask.reworkProviderCheck.alternateQuotaExhausted }
        : {}),
    });
    if (providerDecision.action === 'reselect') {
      activeChildLlm = providerDecision.selection;
      childLlmReselected = true;
      childLlmReselections.push({
        round,
        previous: providerDecision.previous,
        selected: providerDecision.selection,
        reason: providerDecision.reason,
      });
    }
  }

  let measured: ImplementRunOutcome;
  try {
    if (input.ask.runImplement) {
      measured = await input.ask.runImplement({
        worktreePath,
        goal,
        round,
        ...(input.ask.reworkNote ? { reworkNote: input.ask.reworkNote } : {}),
        goalOnlyRework: input.ask.goalOnlyRework === true,
        childLlm: activeChildLlm,
        escalateTier,
      });
    } else if (input.ask.implementOutcome) {
      measured = input.ask.implementOutcome;
    } else {
      throw new Error('implement stage requires either runImplement callback or implementOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: ImplementStageResult = {
      stage: 'implement',
      round,
      ok: false,
      summary: reason,
      toolCalls: null,
      changedFiles: [],
      termination: 'aborted',
      goalOnlyReworkUsed,
      childLlm: activeChildLlm,
      childLlmReselected,
      childLlmReselections,
      escalateTier,
      providerError: reason,
      credentialFailure: false,
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'implement-error',
      result,
      evidence: { stage: 'implement', runId, round, worktreePath, error: reason },
      patch: buildImplementPatch(result),
    };
  }

  const classified = evaluateImplementOutcome(measured, {
    ...(input.ask.requireChanges !== undefined ? { requireChanges: input.ask.requireChanges } : {}),
  });
  const toolCalls = typeof measured.toolCalls === 'number' && Number.isSafeInteger(measured.toolCalls)
    ? measured.toolCalls
    : null;
  const changedFiles = [...(measured.changedFiles ?? [])];
  const result: ImplementStageResult = {
    stage: 'implement',
    round,
    ok: measured.ok,
    summary: measured.summary ?? classified.reason,
    toolCalls,
    changedFiles,
    termination: classified.termination,
    goalOnlyReworkUsed,
    childLlm: activeChildLlm,
    childLlmReselected,
    childLlmReselections,
    escalateTier,
    providerError: measured.providerError?.trim() || null,
    credentialFailure: measured.credentialFailure === true,
    reason: classified.reason,
  };

  return {
    exit: classified.exit,
    outcome: classified.outcome,
    result,
    evidence: {
      stage: 'implement',
      runId,
      round,
      worktreePath,
      ok: result.ok,
      toolCalls: result.toolCalls,
      changedFileCount: result.changedFiles.length,
      termination: result.termination,
      goalOnlyReworkUsed: result.goalOnlyReworkUsed,
      childLlmReselected: result.childLlmReselected,
      ...(providerDecision ? { providerDecision: providerDecision.action, providerDecisionReason: providerDecision.reason } : {}),
      escalateTier: result.escalateTier,
      reason: result.reason,
    },
    patch: buildImplementPatch(result),
  };
};
