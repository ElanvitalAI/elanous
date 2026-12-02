// SIM-WORLD supervisors · MARKET-CORE-MY-WORLD (0.4.9 P1):
// Verifies the consumer "My World" screen (machines, agents, keys, costs) and proof-gated
// savings metrics (unverified hidden -> verified published) across seeds 1-5 on legacy & graph.
import { buildMyWorldScreen, renderMyWorldScreen } from '../../../market/my-world.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMarketCoreMyWorld(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const proofHash = String(ctx.seed).padStart(64, '0');
  const unverifiedScreen = buildMyWorldScreen({
    machines: [{ id: `box-${ctx.seed}`, platform: 'macos', status: 'ready' }],
    agents: [{ id: 'llm-cost-guardian', name: 'LLM Cost Guardian', kpiStatus: 'healthy', securityBadge: 'strict-4/4' }],
    keys: [{ id: `sub-${ctx.seed}`, provider: 'sub-plan', billingMode: 'subscription', configured: true }],
    costs: { periodDays: 7, paidCreditUsd: ctx.seed, subscriptionUtilizationPct: 80 },
    savings: { estimatedCostSavedUsd: 50 + ctx.seed, estimatedHoursSaved: 5 + ctx.seed },
  });

  if (unverifiedScreen.savings.publishable || unverifiedScreen.savings.costSavedUsd !== null) {
    return fail('unverified-savings-leaked', unverifiedScreen.savings);
  }

  const verifiedScreen = buildMyWorldScreen({
    machines: unverifiedScreen.machines,
    agents: unverifiedScreen.agents,
    keys: unverifiedScreen.keys,
    costs: unverifiedScreen.costs,
    savings: {
      estimatedCostSavedUsd: 50 + ctx.seed,
      estimatedHoursSaved: 5 + ctx.seed,
      proof: {
        command: 'elanous cost proof --window 7d',
        measuredWindowDays: 7,
        sha256: proofHash,
        verified: true,
      },
    },
  });

  if (!verifiedScreen.savings.publishable || verifiedScreen.savings.costSavedUsd !== 50 + ctx.seed) {
    return fail('verified-savings-not-published', verifiedScreen.savings);
  }

  const text = renderMyWorldScreen(verifiedScreen);
  if (!text.includes('Machines: 1/1 ready') || !text.includes('Verified savings')) {
    return fail('rendered-screen-missing-sections', text);
  }

  ctx.recorder.event('market:my-world', {
    seed: ctx.seed,
    engine: ctx.engine,
    unverifiedPublishable: unverifiedScreen.savings.publishable,
    verifiedPublishable: verifiedScreen.savings.publishable,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MARKET-CORE-MY-WORLD-PROOF-GATE',
    title: 'MARKET-CORE-MY-WORLD aggregates machines/agents/keys/costs and hides savings numbers until proof receipt is verified',
    run: runMarketCoreMyWorld,
  },
];
