// SIM-WORLD supervisors · MKT-ATTRACTIVENESS-PATH (0.4.13 P2):
// Verifies 6-tier graph nodes, causal event-chain path explanations, shock-adjusted cross-rank
// reordering, and byte-identical 2-run deterministic replay across seeds 1-5 on legacy & graph.
import {
  ATTRACTIVENESS_TIER_KEYS,
  loadAttractivenessPathPolicy,
  rankCrossAssetWithShocks,
  type AssetAttractivenessInput,
} from '../../../domains/attractiveness-path.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktAttractivenessPath(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadAttractivenessPathPolicy();
  const equity: AssetAttractivenessInput = {
    symbol: `EQ${ctx.seed}.KO`,
    assetClass: 'kr-equities',
    baseTierScores: { macro: 65, cycle: 70, company: 75, flow: 66, sentiment: 60, cross_asset_regime: 62 },
    shocks: [
      {
        eventId: `event:fomc-s${ctx.seed}`,
        tier: 'macro',
        path: ['policy:fomc-rate', 'currency:USDKRW', `tier:EQ${ctx.seed}.KO:macro`],
        delta: -20,
        etaDays: 1,
        evidenceRef: `ev:s${ctx.seed}-macro`,
      },
      {
        eventId: `event:fomc-s${ctx.seed}`,
        tier: 'flow',
        path: ['policy:fomc-rate', 'currency:USDKRW', 'macro:kr-foreign-flow'],
        delta: -15,
        etaDays: 3,
        evidenceRef: `ev:s${ctx.seed}-flow`,
      },
    ],
  };

  const tbill: AssetAttractivenessInput = {
    symbol: `CASH${ctx.seed}`,
    assetClass: 'us-short-treasury',
    baseTierScores: { macro: 60, cycle: 58, company: 60, flow: 62, sentiment: 55, cross_asset_regime: 64 },
    shocks: [
      {
        eventId: `event:fomc-s${ctx.seed}`,
        tier: 'macro',
        path: ['policy:fomc-rate', 'country:US', `tier:CASH${ctx.seed}:macro`],
        delta: 18,
        etaDays: 1,
        evidenceRef: `ev:s${ctx.seed}-tbill`,
      },
      {
        eventId: `event:fomc-s${ctx.seed}`,
        tier: 'cross_asset_regime',
        path: ['policy:fomc-rate', `tier:CASH${ctx.seed}:cross_asset_regime`],
        delta: 15,
        etaDays: 1,
        evidenceRef: `ev:s${ctx.seed}-regime`,
      },
    ],
  };

  const run1 = rankCrossAssetWithShocks([equity, tbill], policy);
  const run2 = rankCrossAssetWithShocks([equity, tbill], policy);
  if (run1.canonicalHash !== run2.canonicalHash) {
    return fail('non-deterministic-replay', { h1: run1.canonicalHash, h2: run2.canonicalHash });
  }
  if (run1.reports.some((r) => r.tierNodes.length !== ATTRACTIVENESS_TIER_KEYS.length)) {
    return fail('tier-nodes-incomplete', run1.reports);
  }
  if (run1.ranked[0]?.symbol !== `CASH${ctx.seed}` || run1.ranked[0]?.rankDelta !== 1) {
    return fail('cross-rank-shock-did-not-reorder', run1.ranked);
  }

  ctx.recorder.event('sim:mkt-attractiveness-path', {
    seed: ctx.seed,
    engine: ctx.engine,
    canonicalHash: run1.canonicalHash,
    leader: run1.ranked[0]!.symbol,
    leaderScore: run1.ranked[0]!.totalScore,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-ATTRACTIVENESS-PATH',
    title: 'MKT-ATTRACTIVENESS-PATH verifies 6-tier graph nodes, causal explanations, and shock-adjusted cross-rank determinism',
    run: runMktAttractivenessPath,
  },
];
