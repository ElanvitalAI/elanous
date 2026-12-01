// SIM-WORLD supervisors · MARKET-CORE-GOAL-TAB (0.4.9 P1):
// Verifies one-line goal -> TA graph -> 5 completion deliverables (pr, doc, research, ops-action, content),
// evidence cards, approval cards (approve & reject), and pilot mode across seeds 1-5 on legacy & graph.
import {
  buildMemberGoalTabView,
  executeGoalTabRun,
  GOAL_DELIVERABLE_KINDS,
  planGoalTabRun,
  resolveGoalApproval,
} from '../../../market/goal-tab.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMarketCoreGoalTab(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const runs = GOAL_DELIVERABLE_KINDS.map((deliverable, idx) => {
    const graph = planGoalTabRun({
      goalLine: `Seed ${ctx.seed} ${deliverable} goal`,
      deliverable,
      runSeq: idx + 1,
    });
    return executeGoalTabRun(graph);
  });

  const view = buildMemberGoalTabView(runs);
  if (view.completedCount !== 3 || view.pendingApprovalCount !== 2) {
    return fail('initial-goal-tab-counts-mismatch', view);
  }

  const opsRun = runs.find((r) => r.graph.deliverable === 'ops-action')!;
  if (opsRun.externalEffectsExecuted !== 0) return fail('ops-executed-before-approval', opsRun);
  const approvedOps = resolveGoalApproval(opsRun, { decision: 'approved', by: `user-${ctx.seed}` });
  if (approvedOps.status !== 'completed' || approvedOps.externalEffectsExecuted !== 1) {
    return fail('ops-approval-failed', approvedOps);
  }

  const contentRun = runs.find((r) => r.graph.deliverable === 'content')!;
  const rejectedContent = resolveGoalApproval(contentRun, { decision: 'rejected', by: `user-${ctx.seed}` });
  if (rejectedContent.status !== 'cancelled' || rejectedContent.externalEffectsExecuted !== 0) {
    return fail('content-rejection-not-cancelled', rejectedContent);
  }

  const pilotRun = executeGoalTabRun(
    planGoalTabRun({ goalLine: `Seed ${ctx.seed} pilot ops`, deliverable: 'ops-action', pilot: true }),
  );
  if (pilotRun.status !== 'completed' || !pilotRun.evidenceCard.pilot || pilotRun.externalEffectsExecuted !== 0) {
    return fail('pilot-run-failed', pilotRun);
  }

  ctx.recorder.event('market:goal-tab', {
    seed: ctx.seed,
    engine: ctx.engine,
    deliverables: GOAL_DELIVERABLE_KINDS,
    pilotExternalEffects: pilotRun.externalEffectsExecuted,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MARKET-CORE-GOAL-TAB-FIVE',
    title: 'MARKET-CORE-GOAL-TAB compiles one-line goals to TA graphs for 5 deliverables with evidence/approval cards and pilot mode',
    run: runMarketCoreGoalTab,
  },
];
