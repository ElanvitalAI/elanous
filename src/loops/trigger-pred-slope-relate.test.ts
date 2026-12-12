// TRIGGER-PRED-SLOPE-RELATE (0.4.13 P1):
// Verifies predicates E (`slope`: price/indicator slope threshold) and F (`relate`: relational edge shock propagation)
// on a deterministic 2022 Fed-rate -> USD/KRW market replay fixture across seeds 1..5,
// asserting exact firing timestamps match the expectation table on every seed.

import { describe, expect, test } from 'bun:test';
import {
  evaluatePredicate,
  parsePredicate,
  type ConditionProbes,
} from './trigger-conditions.js';

interface MarketTick {
  readonly at: string;
  readonly fedFundsRate: number; // %
  readonly usdKrw: number;       // KRW per USD
}

// 2022 Fed rapid-hiking -> USD/KRW shock replay fixture (10-minute bar spacing in replay universe)
const BASE_MARKET_REPLAY: readonly MarketTick[] = [
  { at: '2022-06-15T18:00:00.000Z', fedFundsRate: 1.00, usdKrw: 1285.0 },
  { at: '2022-06-15T18:10:00.000Z', fedFundsRate: 1.00, usdKrw: 1286.0 },
  // FOMC 75bp hike announced -> relate shock fires at 18:20, USD/KRW surges (+22 KRW in 20m -> slope fires at 18:20)
  { at: '2022-06-15T18:20:00.000Z', fedFundsRate: 1.75, usdKrw: 1307.0 },
  // Sustained elevated level (same episode -> must keep same key, no duplicate fire)
  { at: '2022-06-15T18:30:00.000Z', fedFundsRate: 1.75, usdKrw: 1320.0 },
  // Calm regime -> rolling window moves past hike, both predicates re-arm
  { at: '2022-06-15T19:00:00.000Z', fedFundsRate: 1.75, usdKrw: 1319.0 },
  { at: '2022-06-15T19:10:00.000Z', fedFundsRate: 1.75, usdKrw: 1318.0 },
  { at: '2022-06-15T19:20:00.000Z', fedFundsRate: 1.75, usdKrw: 1318.5 },
  // Second jumbo hike (+75bp) -> re-armed relate & slope fire again at 19:30
  { at: '2022-06-15T19:30:00.000Z', fedFundsRate: 2.50, usdKrw: 1344.0 },
];

const EXPECTED_FIRE_TABLE = {
  slopeFireTimes: [
    '2022-06-15T18:20:00.000Z',
    '2022-06-15T19:30:00.000Z',
  ],
  relateFireTimes: [
    '2022-06-15T18:20:00.000Z',
    '2022-06-15T19:30:00.000Z',
  ],
};

function seededNoise(seed: number, step: number): number {
  const raw = Math.sin(seed * 31 + step * 97) * 100;
  return (raw - Math.floor(raw)) - 0.5;
}

function makeReplayProbes(state: { nowIso: string; fedFundsRate: number; usdKrw: number }): ConditionProbes {
  return {
    now: () => new Date(state.nowIso),
    watch: async () => null,
    mtimeMs: () => null,
    readJson: (path) => {
      if (path === 'market.json') {
        return { fed_funds_rate: state.fedFundsRate, usd_krw: state.usdKrw };
      }
      return undefined;
    },
    readLines: () => [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 1,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };
}

describe('TRIGGER-PRED-SLOPE-RELATE (0.4.13 P1): market slope & relational shock propagation predicates', () => {
  test('parsePredicate validates slope and relate YAML declarations and rejects malformed inputs', () => {
    const slope = parsePredicate({
      kind: 'slope',
      name: 'usdkrw-surge',
      series: { json: 'market.json', field: 'usd_krw' },
      window_min: 20,
      direction: 'rising',
      min_slope_per_min: 0.8, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (USD/KRW surge slope fixture)
      unit: 'absolute',
    });
    expect(slope).toMatchObject({
      kind: 'slope',
      name: 'usdkrw-surge',
      windowMin: 20,
      direction: 'rising',
      minSlopePerMin: 0.8, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (USD/KRW surge slope fixture)
      unit: 'absolute',
    });

    const relate = parsePredicate({
      kind: 'relate',
      name: 'fed-to-krw',
      source: { json: 'market.json', field: 'fed_funds_rate' },
      target: { json: 'market.json', field: 'usd_krw' },
      edge: { from: 'us-fed-rate', to: 'usd-krw', relation: 'rate-differential-shock', weight: 0.85, direction: 'same' },
      source_min_delta: 0.5,
      min_impact: 0.4, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (Fed->KRW impact fixture)
      window_min: 20,
      confirm_target: true,
    });
    expect(relate).toMatchObject({
      kind: 'relate',
      name: 'fed-to-krw',
      edge: { from: 'us-fed-rate', to: 'usd-krw', weight: 0.85, direction: 'same' },
      sourceMinDelta: 0.5,
      minImpact: 0.4, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (Fed->KRW impact fixture)
      confirmTarget: true,
    });

    expect(() => parsePredicate({
      kind: 'slope',
      series: { json: 'market.json', field: 'usd_krw' },
      window_min: 20,
      direction: 'sideways',
      min_slope_per_min: 1, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (validation test)
    })).toThrow('direction must be rising|falling|either');

    expect(() => parsePredicate({
      kind: 'slope',
      series: { json: 'market.json', field: 'usd_krw' },
      window_min: 20,
      mode: 'rate',
    })).toThrow('cannot combine rolling-window and previous-evaluation slope fields');

    expect(() => parsePredicate({
      kind: 'relate',
      source: { json: 'market.json', field: 'fed_funds_rate' },
      target: { json: 'market.json', field: 'usd_krw' },
      edge: { from: 'a', to: 'b', relation: 'shock', weight: -1 },
      source_min_delta: 0.5,
      min_impact: 0.4, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (validation test)
      window_min: 20,
    })).toThrow('edge.weight must be positive');
  });

  test('2022 Fed -> USD/KRW market replay fires slope and relate at exact expected timestamps across seeds 1..5', async () => {
    const slopePred = parsePredicate({
      kind: 'slope',
      name: 'usdkrw-surge',
      series: { json: 'market.json', field: 'usd_krw' },
      window_min: 20,
      direction: 'rising',
      min_slope_per_min: 0.8, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (USD/KRW surge slope fixture)
      unit: 'absolute',
    });
    const relatePred = parsePredicate({
      kind: 'relate',
      name: 'fed-to-krw',
      source: { json: 'market.json', field: 'fed_funds_rate' },
      target: { json: 'market.json', field: 'usd_krw' },
      edge: { from: 'us-fed-rate', to: 'usd-krw', relation: 'rate-differential-shock', weight: 0.85, direction: 'same' },
      source_min_delta: 0.5,
      min_impact: 0.4, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (Fed->KRW impact fixture)
      window_min: 20,
      confirm_target: true,
    });

    for (const seed of [1, 2, 3, 4, 5]) {
      const state = { nowIso: BASE_MARKET_REPLAY[0]!.at, fedFundsRate: 1.0, usdKrw: 1285.0 };
      const probes = makeReplayProbes(state);
      const memo: Record<string, unknown> = {};
      const firedSlopeKeys = new Set<string>();
      const firedRelateKeys = new Set<string>();
      const slopeFireTimes: string[] = [];
      const relateFireTimes: string[] = [];

      for (let i = 0; i < BASE_MARKET_REPLAY.length; i += 1) {
        const bar = BASE_MARKET_REPLAY[i]!;
        // Small deterministic seed-dependent market microstructure jitter (<= 0.4 KRW, never crosses hike threshold)
        const krwJitter = seededNoise(seed, i) * 0.4;
        state.nowIso = bar.at;
        state.fedFundsRate = bar.fedFundsRate;
        state.usdKrw = Number((bar.usdKrw + krwJitter).toFixed(3));

        const slopeRes = await evaluatePredicate(slopePred, probes, { sinceIso: BASE_MARKET_REPLAY[0]!.at, expand: (s) => s, memo });
        if (slopeRes.met && !firedSlopeKeys.has(slopeRes.key)) {
          firedSlopeKeys.add(slopeRes.key);
          slopeFireTimes.push(bar.at);
        }

        const relateRes = await evaluatePredicate(relatePred, probes, { sinceIso: BASE_MARKET_REPLAY[0]!.at, expand: (s) => s, memo });
        if (relateRes.met && !firedRelateKeys.has(relateRes.key)) {
          firedRelateKeys.add(relateRes.key);
          relateFireTimes.push(bar.at);
        }
      }

      expect(slopeFireTimes).toEqual(EXPECTED_FIRE_TABLE.slopeFireTimes);
      expect(relateFireTimes).toEqual(EXPECTED_FIRE_TABLE.relateFireTimes);
    }
  });

  test('relate supports inverse relational edges (e.g. rising yield -> falling bond price) and fails closed when target moves opposite to expected shock', async () => {
    const inversePred = parsePredicate({
      kind: 'relate',
      name: 'yield-to-bond',
      source: { json: 'market.json', field: 'fed_funds_rate' },
      target: { json: 'market.json', field: 'usd_krw' },
      edge: { from: 'us10y', to: 'tlt-price', relation: 'duration-inverse', weight: 1.2, direction: 'inverse' },
      source_min_delta: 0.25,
      min_impact: 0.3, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (inverse bond shock fixture)
      window_min: 30,
      confirm_target: true,
    });

    const state = { nowIso: '2022-06-15T18:00:00.000Z', fedFundsRate: 3.0, usdKrw: 110.0 };
    const probes = makeReplayProbes(state);
    const memo: Record<string, unknown> = {};

    // Baseline
    expect((await evaluatePredicate(inversePred, probes, { sinceIso: state.nowIso, expand: (s) => s, memo })).met).toBe(false);

    // Rate rises +0.5, target ALSO rises (contradicts inverse edge) -> confirm_target blocks fire
    state.nowIso = '2022-06-15T18:10:00.000Z';
    state.fedFundsRate = 3.5;
    state.usdKrw = 112.0;
    expect((await evaluatePredicate(inversePred, probes, { sinceIso: state.nowIso, expand: (s) => s, memo })).met).toBe(false);

    // Target drops below baseline (matches inverse shock sign) -> fires!
    state.nowIso = '2022-06-15T18:20:00.000Z';
    state.usdKrw = 104.0;
    const fired = await evaluatePredicate(inversePred, probes, { sinceIso: state.nowIso, expand: (s) => s, memo });
    expect(fired.met).toBe(true);
    expect(fired.evidence).toContain('inverse');
  });
  test('relate target_min_delta: a lagged target inside noise does not confirm the shock; the propagation bar does (unset = unchanged)', async () => {
    const decl = {
      kind: 'relate',
      name: 'fed-to-krw-lag',
      source: { json: 'market.json', field: 'fed_funds_rate' },
      target: { json: 'market.json', field: 'usd_krw' },
      edge: { from: 'us-fed-rate', to: 'usd-krw', relation: 'rate-differential-shock', weight: 0.85, direction: 'same' },
      source_min_delta: 0.5,
      min_impact: 0.4, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §2 (Fed->KRW impact fixture)
      window_min: 20,
      confirm_target: true,
    };
    expect(() => parsePredicate({ ...decl, confirm_target: false, target_min_delta: 5 })).toThrow('target_min_delta requires confirm_target: true');
    expect(() => parsePredicate({ ...decl, target_min_delta: 0 })).toThrow('target_min_delta must be positive and finite');
    const floored = parsePredicate({ ...decl, target_min_delta: 5 });
    expect(floored).toMatchObject({ kind: 'relate', targetMinDelta: 5 });
    expect(parsePredicate(decl)).not.toHaveProperty('targetMinDelta');

    const bars = [
      { at: '2022-06-15T18:00:00.000Z', fedFundsRate: 1.0, usdKrw: 1285.0 },
      { at: '2022-06-15T18:10:00.000Z', fedFundsRate: 1.0, usdKrw: 1285.4 },
      { at: '2022-06-15T18:20:00.000Z', fedFundsRate: 1.75, usdKrw: 1285.1 },
      { at: '2022-06-15T18:30:00.000Z', fedFundsRate: 1.75, usdKrw: 1307.0 },
    ];
    const replay = async (pred: ReturnType<typeof parsePredicate>) => {
      const state = { nowIso: bars[0]!.at, fedFundsRate: 1.0, usdKrw: 1285.0 };
      const probes = makeReplayProbes(state);
      const memo: Record<string, unknown> = {};
      const out: Array<{ met: boolean; evidence: string }> = [];
      for (const bar of bars) {
        Object.assign(state, { nowIso: bar.at, fedFundsRate: bar.fedFundsRate, usdKrw: bar.usdKrw });
        const r = await evaluatePredicate(pred, probes, { sinceIso: bars[0]!.at, expand: (s) => s, memo });
        out.push({ met: r.met, evidence: r.evidence });
      }
      return out;
    };
    const withFloor = await replay(floored);
    expect(withFloor.map(r => r.met)).toEqual([false, false, false, true]);
    expect(withFloor[2]!.evidence).toContain('targetMin=5 confirmed=false');
    expect(withFloor[3]!.evidence).toContain('targetMin=5 confirmed=true');
    const unset = await replay(parsePredicate(decl));
    expect(unset.map(r => r.met)).toEqual([false, false, true, true]);
    expect(unset[2]!.evidence).not.toContain('targetMin');
  });
});
