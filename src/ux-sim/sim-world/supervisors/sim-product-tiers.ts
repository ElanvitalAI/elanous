// SIM-WORLD supervisors · SIM-PRODUCT-TIERS (0.4.9 P1):
// Verifies Elanous Sim free/pro/advanced entitlement matrix, pricing non-disclosure lock,
// host-owned membership resolution, and doc/package feature key parity across seeds 1-5.
import {
  authorizeSimFeature,
  canDiscloseSimPricing,
  createSimTierGate,
  summarizeSimTier,
  verifySimTierConsistency,
} from '../../../plugins/elanous-sim/consumer.js';
import { createMemberTierStore, memberTierResolver } from '../../../members/tier-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimProductTiers(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const consistency = verifySimTierConsistency();
  if (!consistency.ok) return fail('doc-package-inconsistent', consistency.issues);

  const pricing = canDiscloseSimPricing();
  if (pricing.allowed || pricing.reason !== 'pricing-undecided') {
    return fail('pricing-lock-broken', pricing);
  }

  const emptyEnv = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  const freeResolver = memberTierResolver(createMemberTierStore({ fixture: 'free' }), emptyEnv, true);
  const proResolver = memberTierResolver(createMemberTierStore({ fixture: 'pro' }), emptyEnv, true);
  const advResolver = memberTierResolver(createMemberTierStore({ fixture: 'advanced' }), emptyEnv);

  const freeSummary = summarizeSimTier(freeResolver);
  const proSummary = summarizeSimTier(proResolver);
  const advSummary = summarizeSimTier(advResolver);
  if (!freeSummary || !proSummary || !advSummary) return fail('tier-summary-null', { freeSummary, proSummary, advSummary });

  const freeGate = createSimTierGate(freeResolver);
  const proGate = createSimTierGate(proResolver);
  const advGate = createSimTierGate(advResolver);

  if (!freeGate.review({ featureKey: 'sim.local_engine' }).allowed || freeGate.review({ featureKey: 'sim.ci_pr_check' }).allowed) {
    return fail('free-tier-gate-wrong', freeSummary.grantedFeatures);
  }
  if (!proGate.review({ featureKey: 'sim.ci_pr_check' }).allowed || proGate.review({ featureKey: 'sim.chaos_fault_library_extended' }).allowed) {
    return fail('pro-tier-gate-wrong', proSummary.grantedFeatures);
  }
  if (!advGate.review({ featureKey: 'sim.chaos_fault_library_extended' }).allowed || advSummary.deniedFeatures.length !== 0) {
    return fail('advanced-tier-gate-wrong', advSummary.deniedFeatures);
  }

  const unknownGrant = authorizeSimFeature('sim.local_engine', { currentTier: () => null });
  if (unknownGrant.allowed || unknownGrant.reason !== 'missing-tier') {
    return fail('missing-tier-not-fail-closed', unknownGrant);
  }

  const monotonic = freeSummary.grantedFeatures.every((k) => proSummary.grantedFeatures.includes(k))
    && proSummary.grantedFeatures.every((k) => advSummary.grantedFeatures.includes(k));
  if (!monotonic) return fail('non-monotonic-tiers', { free: freeSummary.grantedFeatures, pro: proSummary.grantedFeatures, adv: advSummary.grantedFeatures });

  ctx.recorder.event('sim:product-tiers', {
    seed: ctx.seed,
    engine: ctx.engine,
    pricingReason: pricing.reason,
    freeCount: freeSummary.grantedFeatures.length,
    proCount: proSummary.grantedFeatures.length,
    advCount: advSummary.grantedFeatures.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-PRODUCT-TIERS',
    title: 'SIM-PRODUCT-TIERS verifies free/pro/advanced entitlements, pricing non-disclosure lock, and doc/package parity',
    run: runSimProductTiers,
  },
];
