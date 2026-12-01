// SIM-WORLD supervisors · MARKET-CORE-LOOP-TEMPLATES (0.4.9 P1):
// Verifies the 3 consumer loop agent templates (LLM Cost Guardian, Repo Quality Gatekeeper,
// Task Butler), KPI card rendering, channel chat approval gating, and strict 4-pillar security
// defaults across seeds 1-5 on legacy & graph engines.
import {
  buildTemplateKpiCard,
  listLoopAgentTemplates,
  respondInTemplateChannel,
  verifyStrictSecurityFour,
} from '../../../market/loop-templates.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMarketCoreLoopTemplates(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const templates = listLoopAgentTemplates();
  if (templates.length !== 3) return fail('expected-3-templates', templates.length);

  for (const tpl of templates) {
    const sec = verifyStrictSecurityFour(tpl.security);
    if (!sec.ok) return fail('security-four-not-strict', { id: tpl.id, missing: sec.missing });

    const healthyCard = buildTemplateKpiCard(tpl, tpl.kpi.target);
    if (healthyCard.status !== 'healthy' || healthyCard.securityBadge !== 'strict-4/4') {
      return fail('healthy-card-mismatch', healthyCard);
    }

    const readChat = respondInTemplateChannel({
      templateId: tpl.id,
      channel: 'chat',
      message: `Status check seed ${ctx.seed}`,
      observedKpi: tpl.kpi.target,
    });
    if (readChat.requiresApproval) return fail('unexpected-approval-on-read', readChat);

    const mutateChat = respondInTemplateChannel({
      templateId: tpl.id,
      channel: 'chat',
      message: `Pause and apply change for seed ${ctx.seed}`,
      observedKpi: tpl.kpi.target + ctx.seed,
    });
    if (!mutateChat.requiresApproval || mutateChat.kpiCard.status !== 'attention') {
      return fail('approval-or-attention-missing', mutateChat);
    }
  }

  ctx.recorder.event('market:loop-templates', {
    seed: ctx.seed,
    engine: ctx.engine,
    templates: templates.map((t) => t.id),
    security: 'strict-4/4',
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MARKET-CORE-LOOP-TEMPLATES-STRICT4',
    title: 'MARKET-CORE-LOOP-TEMPLATES verifies 3 consumer loop templates, KPI cards, channel chat gating, and strict 4-pillar security',
    run: runMarketCoreLoopTemplates,
  },
];
