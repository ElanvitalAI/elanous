// SI-STAGE-REVIEW (0.4.12 P1 · W2 2b): executable `Stage<ReviewStageAsk, ReviewStageResult>` for the
// self-implement review stage. When reflection dismisses all must-fix items (0 surviving must-fix),
// transitions `fail` -> `pass` (`verdict: 'warn'`, `exit: 'done'`, `outcome: 'pass'`), preserving
// dismissed count and full serializable `StatePatch` for `RunState.review`.
import type { Stage, StageExit, StageInput, StageOutput, StatePatch } from './envelope.js';

export type ReviewVerdict = 'pass' | 'warn' | 'fail';

export interface ReviewRunOutcome {
  readonly verdict: ReviewVerdict;
  readonly reviewed?: boolean;
  readonly mustFix?: readonly string[];
  readonly shouldFix?: readonly string[];
  readonly summary?: string | null;
  readonly headCommit?: string | null;
}

export interface ReviewReflectOutcome {
  readonly survivingMustFix: readonly string[];
  readonly dismissedMustFix: readonly string[];
  readonly note?: string;
}

export interface ReviewStageAsk {
  readonly worktreePath: string;
  readonly headCommit?: string | null;
  readonly round?: number;
  readonly reviewOutcome?: ReviewRunOutcome;
  readonly runReview?: (input: {
    readonly worktreePath: string;
    readonly headCommit?: string | null;
    readonly round: number;
  }) => Promise<ReviewRunOutcome> | ReviewRunOutcome;
  /** Optional reflection pass over must-fix findings; if every must-fix is dismissed, review passes as `warn`. */
  readonly reflectMustFix?: (input: {
    readonly mustFix: readonly string[];
    readonly round: number;
  }) => Promise<ReviewReflectOutcome> | ReviewReflectOutcome;
}

export interface ReviewStageResult {
  readonly stage: 'review';
  readonly verdict: ReviewVerdict | null;
  readonly reviewed: boolean;
  readonly mustFix: readonly string[];
  readonly shouldFix: readonly string[];
  readonly dismissedMustFix: readonly string[];
  readonly summary: string | null;
  readonly reviewedHeadCommit: string | null;
  readonly reason: string;
}

export interface ReviewVerdictDecision {
  readonly verdict: ReviewVerdict;
  readonly exit: StageExit;
  readonly outcome: 'pass' | 'warn' | 'fail';
  readonly mustFix: readonly string[];
  readonly dismissedMustFix: readonly string[];
  readonly reason: string;
}

/**
 * Pure W2 2b review classification:
 * - If reflection dismissed all must-fix findings (original mustFix > 0 && surviving === 0):
 *   effective verdict upgrades to `'warn'`, `outcome: 'pass'`, `exit: 'done'` (`must-fix 전부 기각 -> pass(warn)`).
 * - If surviving must-fix > 0 or verdict === 'fail' with no all-dismissed reflection:
 *   `verdict: 'fail'`, `outcome: 'fail'`, `exit: 'rework'`.
 * - Otherwise (`pass` or `warn` with 0 surviving must-fix):
 *   `exit: 'done'`, `outcome: verdict === 'warn' ? 'warn' : 'pass'`.
 */
export function evaluateReviewVerdict(
  raw: ReviewRunOutcome,
  reflection?: ReviewReflectOutcome,
): ReviewVerdictDecision {
  const originalMustFix = [...(raw.mustFix ?? [])].map((s) => s.trim()).filter(Boolean);
  const dismissedMustFix = reflection
    ? [...reflection.dismissedMustFix].map((s) => s.trim()).filter(Boolean)
    : [];
  const survivingMustFix = reflection
    ? [...reflection.survivingMustFix].map((s) => s.trim()).filter(Boolean)
    : originalMustFix;

  const allDismissed = originalMustFix.length > 0 && survivingMustFix.length === 0 && dismissedMustFix.length >= originalMustFix.length;
  if (allDismissed) {
    return {
      verdict: 'warn',
      exit: 'done',
      outcome: 'pass',
      mustFix: [],
      dismissedMustFix,
      reason: reflection?.note?.trim()
        ? `all ${dismissedMustFix.length} must-fix finding(s) dismissed -> pass(warn): ${reflection.note.trim()}`
        : `all ${dismissedMustFix.length} must-fix finding(s) dismissed -> pass(warn)`,
    };
  }

  if (survivingMustFix.length > 0 || raw.verdict === 'fail') {
    return {
      verdict: 'fail',
      exit: 'rework',
      outcome: 'fail',
      mustFix: survivingMustFix,
      dismissedMustFix,
      reason: survivingMustFix.length > 0
        ? `${survivingMustFix.length} surviving must-fix finding(s)`
        : 'review verdict fail',
    };
  }

  if (raw.verdict === 'warn') {
    return {
      verdict: 'warn',
      exit: 'done',
      outcome: 'warn',
      mustFix: [],
      dismissedMustFix,
      reason: 'review passed with warnings',
    };
  }

  return {
    verdict: 'pass',
    exit: 'done',
    outcome: 'pass',
    mustFix: [],
    dismissedMustFix,
    reason: 'review passed cleanly',
  };
}

function buildReviewPatch(result: ReviewStageResult): StatePatch {
  return [
    { op: 'set', path: ['review', 'verdict'], value: result.verdict },
    { op: 'set', path: ['review', 'reviewed'], value: result.reviewed },
    { op: 'set', path: ['review', 'mustFix'], value: [...result.mustFix] },
    { op: 'set', path: ['review', 'shouldFix'], value: [...result.shouldFix] },
    { op: 'set', path: ['review', 'summary'], value: result.summary },
    { op: 'set', path: ['review', 'reviewedHeadCommit'], value: result.reviewedHeadCommit },
  ];
}

/** W2 2b executable review stage (`Stage<ReviewStageAsk, ReviewStageResult>`). */
export const runReviewStage: Stage<ReviewStageAsk, ReviewStageResult> = async (
  input: StageInput<ReviewStageAsk>,
): Promise<StageOutput<ReviewStageResult>> => {
  const runId = input.context?.identity?.runId ?? 'unknown-run';
  const round = input.ask.round ?? input.prior?.impl?.round ?? 1;
  const worktreePath = input.ask.worktreePath?.trim() ?? '';

  if (!worktreePath) {
    const result: ReviewStageResult = {
      stage: 'review',
      verdict: null,
      reviewed: false,
      mustFix: [],
      shouldFix: [],
      dismissedMustFix: [],
      summary: null,
      reviewedHeadCommit: null,
      reason: 'worktreePath is required for review stage',
    };
    return {
      exit: 'failed',
      outcome: 'invalid-worktree',
      result,
      evidence: { stage: 'review', runId, round, error: result.reason },
      patch: buildReviewPatch(result),
    };
  }

  let measured: ReviewRunOutcome;
  try {
    if (input.ask.runReview) {
      measured = await input.ask.runReview({
        worktreePath,
        headCommit: input.ask.headCommit ?? null,
        round,
      });
    } else if (input.ask.reviewOutcome) {
      measured = input.ask.reviewOutcome;
    } else {
      throw new Error('review stage requires either runReview callback or reviewOutcome measurement');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const result: ReviewStageResult = {
      stage: 'review',
      verdict: null,
      reviewed: false,
      mustFix: [],
      shouldFix: [],
      dismissedMustFix: [],
      summary: null,
      reviewedHeadCommit: null,
      reason,
    };
    return {
      exit: 'failed',
      outcome: 'review-error',
      result,
      evidence: { stage: 'review', runId, round, worktreePath, error: reason },
      patch: buildReviewPatch(result),
    };
  }

  const rawMustFix = [...(measured.mustFix ?? [])].map((s) => s.trim()).filter(Boolean);
  let reflection: ReviewReflectOutcome | undefined;
  if (rawMustFix.length > 0 && input.ask.reflectMustFix) {
    try {
      reflection = await input.ask.reflectMustFix({ mustFix: rawMustFix, round });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const result: ReviewStageResult = {
        stage: 'review',
        verdict: 'fail',
        reviewed: measured.reviewed ?? true,
        mustFix: rawMustFix,
        shouldFix: [...(measured.shouldFix ?? [])],
        dismissedMustFix: [],
        summary: measured.summary ?? null,
        reviewedHeadCommit: measured.headCommit ?? input.ask.headCommit ?? null,
        reason: `reflection failed: ${reason}`,
      };
      return {
        exit: 'rework',
        outcome: 'fail',
        result,
        evidence: { stage: 'review', runId, round, worktreePath, reflectionError: reason },
        patch: buildReviewPatch(result),
      };
    }
  }

  const decision = evaluateReviewVerdict(measured, reflection);
  const shouldFix = [...(measured.shouldFix ?? [])].map((s) => s.trim()).filter(Boolean);
  const reviewedHeadCommit = measured.headCommit ?? input.ask.headCommit ?? null;
  const result: ReviewStageResult = {
    stage: 'review',
    verdict: decision.verdict,
    reviewed: measured.reviewed ?? true,
    mustFix: decision.mustFix,
    shouldFix,
    dismissedMustFix: decision.dismissedMustFix,
    summary: measured.summary ?? null,
    reviewedHeadCommit,
    reason: decision.reason,
  };

  return {
    exit: decision.exit,
    outcome: decision.outcome,
    result,
    evidence: {
      stage: 'review',
      runId,
      round,
      worktreePath,
      verdict: result.verdict,
      mustFixCount: result.mustFix.length,
      dismissedCount: result.dismissedMustFix.length,
      shouldFixCount: result.shouldFix.length,
      reviewedHeadCommit,
      reason: result.reason,
    },
    patch: buildReviewPatch(result),
  };
};
