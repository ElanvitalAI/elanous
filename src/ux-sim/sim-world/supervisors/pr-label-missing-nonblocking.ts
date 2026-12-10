// PR-LABEL-MISSING-NONBLOCKING-1 — the real draft-PR handler does not require labels.
// A missing label still opens the draft. An input outside that case keeps main's result.

import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import { runPreserveStage, type PreserveStageAsk } from '../../../self-implement/stages/preserve.js';
import type { SimWorldScenario } from '../types.js';

const stageContext = {} as StageContext;
const stagePrior = {} as StagePrior;

const POLICY: NonNullable<PreserveStageAsk['policy']> = {
  version: 1,
  allowedFailureStages: ['review-blocked'],
  defaultDisposition: 'draft-pr',
  preserveWorktreeOnPushFailure: true,
  pushFailureExit: 'needs-human',
  maxReasonChars: 240,
};

function ask(labels: readonly string[] | undefined, open: boolean): PreserveStageAsk {
  return {
    runId: 'pr-label-missing',
    stage: 'review-blocked',
    reason: 'label set was not observed',
    worktreePath: '/tmp/pr-label-missing',
    branch: 'hand-100/pr-label-missing',
    title: 'draft without a label',
    disposition: 'draft-pr',
    policy: POLICY,
    preserveBranch: () => true,
    openDraftPr: open
      ? () => ({ url: 'https://github.com/org/repo/pull/44870', number: 44870 })
      : undefined,
    ...(labels === undefined ? {} : { childSummary: labels.join(',') }),
  };
}

/** Missing labels do not block. No opener is outside the case and stays a branch, as main does. */
export async function observeMissingLabel(): Promise<{
  opened: boolean;
  number: number | null;
  outsideHeld: boolean;
}> {
  const missing = await runPreserveStage({ ask: ask(undefined, true), context: stageContext, prior: stagePrior });
  const outside = await runPreserveStage({ ask: ask([], false), context: stageContext, prior: stagePrior });
  return {
    opened: missing.exit === 'done' && missing.result.mode === 'draft-pr' && missing.result.preserved,
    number: missing.result.prNumber,
    outsideHeld: outside.exit === 'done' && outside.result.mode === 'branch' && outside.result.prNumber === null,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-LABEL-MISSING-NONBLOCKING',
  title: 'A missing label does not block the real draft-PR handler',
  async run(ctx) {
    const observed = await observeMissingLabel();
    ctx.recorder.event('pr-label-missing', observed);
    if (observed.opened && observed.number === 44870 && observed.outsideHeld) return { ok: true };
    return { ok: false, reason: 'label-blocked-draft', diff: JSON.stringify(observed) };
  },
}];
