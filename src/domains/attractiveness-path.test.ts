// MKT-ATTRACTIVENESS-PATH (0.4.13 P2) — tests 6-tier graph nodes, causal path explanations,
// shock-adjusted cross-rank reordering, and byte-identical 2-run deterministic replay.
import { describe, expect, test } from 'bun:test';
import {
  ATTRACTIVENESS_TIER_KEYS,
  evaluateAttractivenessWithPath,
  loadAttractivenessPathPolicy,
  rankCrossAssetWithShocks,
  type AssetAttractivenessInput,
} from './attractiveness-path.js';

const KR_EQUITY: AssetAttractivenessInput = {
  symbol: '005930.KO',
  assetClass: 'kr-equities',
  baseTierScores: {
    macro: 64,
    cycle: 72,
    company: 76,
    flow: 68,
    sentiment: 60,
    cross_asset_regime: 62,
  },
  shocks: [
    {
      eventId: 'event:fomc-hike-2022',
      tier: 'macro',
      path: ['policy:fomc-rate', 'currency:USDKRW', 'tier:005930.KO:macro'],
      delta: -20,
      etaDays: 1,
      evidenceRef: 'ev:fomc-2022-06',
    },
    {
      eventId: 'event:fomc-hike-2022',
      tier: 'flow',
      path: ['policy:fomc-rate', 'currency:USDKRW', 'macro:kr-foreign-flow'],
      delta: -18,
      etaDays: 3,
      evidenceRef: 'ev:krx-flow-2022-06',
    },
  ],
};

const US_TBILL: AssetAttractivenessInput = {
  symbol: 'SGOV',
  assetClass: 'us-short-treasury',
  baseTierScores: {
    macro: 60,
    cycle: 58,
    company: 60,
    flow: 62,
    sentiment: 55,
    cross_asset_regime: 64,
  },
  shocks: [
    {
      eventId: 'event:fomc-hike-2022',
      tier: 'macro',
      path: ['policy:fomc-rate', 'country:US', 'tier:SGOV:macro'],
      delta: 18,
      etaDays: 1,
      evidenceRef: 'ev:fomc-2022-06',
    },
    {
      eventId: 'event:fomc-hike-2022',
      tier: 'cross_asset_regime',
      path: ['policy:fomc-rate', 'tier:SGOV:cross_asset_regime'],
      delta: 15,
      etaDays: 1,
      evidenceRef: 'ev:yield-curve-2022-06',
    },
  ],
};

describe('MKT-ATTRACTIVENESS-PATH — 6-tier graph nodes, causal explanations & shock cross-rank', () => {
  test('projects all 6 tiers as graph nodes with causal path explanations and matches identically across 2 runs', () => {
    const policy = loadAttractivenessPathPolicy();
    const run1 = evaluateAttractivenessWithPath(KR_EQUITY, policy);
    const run2 = evaluateAttractivenessWithPath(KR_EQUITY, policy);

    expect(run1).toEqual(run2);
    expect(run1.canonicalHash).toBe(run2.canonicalHash);
    expect(run1.tierNodes.map((n) => n.tier)).toEqual([...ATTRACTIVENESS_TIER_KEYS]);
    expect(run1.shockNetDelta).toBe(-7.62);
    expect(run1.totalScore).toBe(60.64);
    expect(run1.signal).toBe('HOLD');
    expect(run1.explanations).toEqual([
      '[macro] policy:fomc-rate -> currency:USDKRW -> tier:005930.KO:macro (-20, eta 1d, ref:ev:fomc-2022-06)',
      '[flow] policy:fomc-rate -> currency:USDKRW -> macro:kr-foreign-flow (-18, eta 3d, ref:ev:krx-flow-2022-06)',
    ]);
  });

  test('cross-rank reflects causal shocks and flips leader deterministically across 2 replay runs', () => {
    const policy = loadAttractivenessPathPolicy();
    const rank1 = rankCrossAssetWithShocks([KR_EQUITY, US_TBILL], policy);
    const rank2 = rankCrossAssetWithShocks([KR_EQUITY, US_TBILL], policy);

    expect(rank1).toEqual(rank2);
    expect(rank1.canonicalHash).toBe(rank2.canonicalHash);

    // Before shock: 005930.KO was #1 (68.14) and SGOV was #2 (59.81).
    // After FOMC shock: SGOV climbs to #1 (66.86 BUY) and 005930.KO drops to #2 (60.52 HOLD).
    expect(rank1.ranked.map((r) => `${r.symbol}:base#${r.baseRank}->now#${r.shockedRank}:${r.signal}`)).toEqual([
      'SGOV:base#2->now#1:BUY',
      '005930.KO:base#1->now#2:HOLD',
    ]);
    expect(rank1.ranked[0]!.rankDelta).toBe(1);
    expect(rank1.ranked[1]!.rankDelta).toBe(-1);
    expect(rank1.ranked[0]!.topDrivers.length).not.toBe(0);
  });
});
