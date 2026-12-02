// SIM-WORLD supervisors · MKT-MEMBER-DISTRIBUTION-GUARD (0.4.13 P2):
// Verifies both compliance branches across seeds 1-5 on legacy & graph engines:
//   1. No compliance decision ID -> refused with explicit reason
//   2. Valid compliance decision ID + «투자 권유 아님» header -> approved
import {
  evaluateMemberDistributionGuard,
  loadMemberDistributionGuardPolicy,
  stampMemberSignalCardHeader,
  type MemberSignalCard,
} from '../../../domains/member-distribution-guard.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktMemberDistributionGuard(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const defaultPolicy = loadMemberDistributionGuardPolicy();
  const rawCard: MemberSignalCard = {
    id: `mkt-card-s${ctx.seed}`,
    channel: 'member-card',
    payloadKind: 'trade-signal',
    memberId: `member-${ctx.seed}`,
    header: `Signal update seed ${ctx.seed}`,
    body: 'Deterministic market summary payload',
  };

  // Branch 1: no compliance decision ID -> refused with reason.
  const stamped = stampMemberSignalCardHeader(rawCard, defaultPolicy);
  const denied = evaluateMemberDistributionGuard(stamped, defaultPolicy);
  if (denied.allowed || denied.code !== 'missing-compliance-decision-id' || !denied.reason) {
    return fail('expected-refusal-without-decision-id', denied);
  }

  // Branch 2: valid compliance decision ID without header -> refused; with header -> approved.
  const approvedPolicy = {
    ...defaultPolicy,
    complianceDecisionId: `DEC-MKT-GUARD-S${ctx.seed}`,
  };
  const missingHeader = evaluateMemberDistributionGuard(rawCard, approvedPolicy);
  if (missingHeader.allowed || missingHeader.code !== 'missing-disclaimer-header') {
    return fail('expected-refusal-without-header', missingHeader);
  }
  const approved = evaluateMemberDistributionGuard(stamped, approvedPolicy);
  if (!approved.allowed || approved.code !== 'approved' || !approved.header.includes(defaultPolicy.requiredCardHeader)) {
    return fail('expected-approval-with-decision-and-header', approved);
  }

  ctx.recorder.event('sim:mkt-member-distribution-guard', {
    seed: ctx.seed,
    engine: ctx.engine,
    deniedCode: denied.code,
    approvedCode: approved.code,
    decisionId: approved.decisionId,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-MEMBER-DISTRIBUTION-GUARD',
    title: 'MKT-MEMBER-DISTRIBUTION-GUARD refuses without compliance decision ID and passes with decision ID + disclaimer header',
    run: runMktMemberDistributionGuard,
  },
];
