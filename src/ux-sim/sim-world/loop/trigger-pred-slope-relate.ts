// TRIGGER-PRED-SLOPE-RELATE — market replay scene (Fed funds rate -> USD/KRW) for TRIGGER-PREDICATES-V2 E·F.
// Drives the REAL registry (`runMarketShockReplay` -> openTriggerRegistry · registerTrigger · tickTriggers · evaluatePredicate)
// with the rolling-window `slope` on USD/KRW and the `relate` edge shock us-fed-rate -> usd-krw. The KRW reaction lags the
// FOMC bar by one bar, so on the hike bar the target has only moved by seeded microstructure noise: `target_min_delta`
// keeps that noise from confirming the shock and the fire lands on the propagation bar on every seed 1..5.
// Literal expectations · LLM 0 · no ssh · no network · clock = registry tick per bar.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runMarketShockReplay, type MarketReplayBar } from '../supervisors/trigger-pred-v2.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const REPLAY_START = '2022-06-15T18:00:00.000Z'; // 출처: FOMC 2022-06-15 statement (18:00Z) replay fixture
export const SEEDS = [1, 2, 3, 4, 5] as const; // 출처: goal done-when «시드 5»

// 출처: replay fixture (10-minute bars) — 75bp hike at +20m and +90m, USD/KRW reacts one bar later.
export const MARKET_BARS: readonly MarketReplayBar[] = [
  { minute: 0, source: 1.0, target: 1285.0 },
  { minute: 10, source: 1.0, target: 1285.4 },
  { minute: 20, source: 1.75, target: 1285.0 },
  { minute: 30, source: 1.75, target: 1307.0 },
  { minute: 40, source: 1.75, target: 1318.0 },
  { minute: 60, source: 1.75, target: 1318.0 },
  { minute: 70, source: 1.75, target: 1318.0 },
  { minute: 80, source: 1.75, target: 1318.3 },
  { minute: 90, source: 2.5, target: 1318.0 },
  { minute: 100, source: 2.5, target: 1341.0 },
  { minute: 110, source: 2.5, target: 1345.0 },
];

export const SLOPE_DECL = {
  kind: 'slope',
  name: 'usdkrw-surge',
  window_min: 20, // 출처: replay fixture (two bars)
  direction: 'rising',
  min_slope_per_min: 0.8, // 출처: replay fixture (USD/KRW surge slope)
  unit: 'absolute',
};

export const RELATE_DECL = {
  kind: 'relate',
  name: 'fed-to-krw',
  edge: { from: 'us-fed-rate', to: 'usd-krw', relation: 'rate-differential-shock', weight: 0.85, direction: 'same' }, // 출처: replay fixture edge
  source_min_delta: 0.5, // 출처: replay fixture (50bp+ policy move)
  min_impact: 0.4, // 출처: replay fixture (Fed->KRW impact)
  window_min: 20, // 출처: replay fixture (two bars)
  confirm_target: true,
  target_min_delta: 5, // 출처: replay fixture (KRW move beyond microstructure noise)
};

export const EXPECTED_FIRES = {
  slope: ['2022-06-15T18:30:00.000Z', '2022-06-15T19:40:00.000Z'],
  relate: ['2022-06-15T18:30:00.000Z', '2022-06-15T19:40:00.000Z'],
};

/** Seeded noise in [-0.2, 0.2) KRW (mulberry32) — never a scene-level Math.random. */
export function seededKrwNoise(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return (u - 0.5) * 0.4; // 출처: replay fixture (±0.2 KRW microstructure jitter)
  };
}

export interface SeedRow { seed: number; slope: string[]; relate: string[]; relateReasons: string[] }

export async function replaySeeds(root: string): Promise<SeedRow[]> {
  const rows: SeedRow[] = [];
  for (const seed of SEEDS) {
    const universeRoot = join(root, `seed-${seed}`);
    const out = await runMarketShockReplay(universeRoot, REPLAY_START, MARKET_BARS, { slope: SLOPE_DECL, relate: RELATE_DECL }, seededKrwNoise(seed));
    rows.push({ seed, slope: out.slopeFires, relate: out.relateFires, relateReasons: out.relateReasons });
  }
  return rows;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, 'market-replay-'));
  try {
    const rows = await replaySeeds(root);
    ctx.recorder.event('trigger-pred-slope-relate', { rows });
    const expected = JSON.stringify(EXPECTED_FIRES);
    for (const r of rows) {
      const observed = JSON.stringify({ slope: r.slope, relate: r.relate });
      if (observed !== expected) return { ok: false, reason: 'fire-times-mismatch', diff: `seed ${r.seed}: ${observed} != ${expected}` };
    }
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIGGER-PRED-SLOPE-RELATE',
    title: 'market replay Fed->USD/KRW: slope (E) and relate edge shock (F) fire at the expected instants on seeds 1..5',
    run,
  },
];
