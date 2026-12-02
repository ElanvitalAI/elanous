import { executeOrchestratorPreserveStage } from '../../../self-implement/orchestrator.js';
import type { StageContext } from '../../../self-implement/stages/context.js';
import type { StagePrior } from '../../../self-implement/stages/envelope.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runSiStagePreserveSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dummyContext = {} as StageContext;
  const dummyPrior = {} as StagePrior;

  const draftRes = await executeOrchestratorPreserveStage(
    {
      runId: `run-s${seed}`,
      stage: 'review-blocked',
      reason: `blocked-s${seed}`,
      worktreePath: `/tmp/wt-s${seed}`,
      branch: `self-impl/s${seed}`,
      title: `WIP seed ${seed}`,
      disposition: 'draft-pr',
      childSummary: `summary-s${seed}`,
      persistSummary: ({ runId }) => `artifact://${runId}/summary.md`,
      preserveBranch: () => true,
      openDraftPr: () => ({ url: `https://github.com/org/repo/pull/${100 + seed}`, number: 100 + seed }),
    },
    dummyContext,
    dummyPrior,
  );
  if (draftRes.exit !== 'done' || draftRes.result.mode !== 'draft-pr') {
    return { ok: false, reason: 'draft-pr-preserve-failed', diff: JSON.stringify(draftRes) };
  }

  const pushFailRes = await executeOrchestratorPreserveStage(
    {
      runId: `run-fail-s${seed}`,
      stage: 'gate-failed',
      reason: `gate-s${seed}`,
      worktreePath: `/tmp/wt-fail-s${seed}`,
      branch: `self-impl/fail-s${seed}`,
      title: `WIP fail ${seed}`,
      disposition: 'branch-only',
      preserveBranch: () => false,
    },
    dummyContext,
    dummyPrior,
  );
  if (pushFailRes.exit !== 'needs-human' || !pushFailRes.result.preserved || pushFailRes.result.mode !== 'worktree-only') {
    return { ok: false, reason: 'worktree-fallback-failed', diff: JSON.stringify(pushFailRes) };
  }

  ctx.recorder.event('sup:si-stage-preserve', {
    seed,
    draftMode: draftRes.result.mode,
    fallbackExit: pushFailRes.exit,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-SI-STAGE-PRESERVE',
    title: 'SI-STAGE-PRESERVE: W3 3b failure-preservation stage draft PR and worktree fallback',
    run: runSiStagePreserveSim,
  },
];
