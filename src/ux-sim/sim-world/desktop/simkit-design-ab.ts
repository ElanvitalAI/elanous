// SIMKIT-DESIGN-AB-VERDICT-3 — Processed metric events reach the A/B verdict.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runSimKitAb } from '../../simkit/ab.js';
import {
  contrastRatio,
  countClicks,
  countOverflows,
  countSmallTargets,
  type Bounds,
  type Size,
} from '../../simkit/design-metrics.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { readSceneMetrics, SIMKIT_METRIC_EVENT, type SimKitReceipt } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

interface DesignFixture {
  readonly colorPairs: ReadonlyArray<readonly [string, string]>;
  readonly targets: readonly Size[];
  readonly container: Bounds;
  readonly elements: readonly Bounds[];
  readonly actions: readonly string[];
}

function measureDesignFixture(fixture: DesignFixture): Record<string, number> {
  return {
    contrastFailures: fixture.colorPairs.filter(([fg, bg]) => contrastRatio(fg, bg) < 4.5).length,
    touchTargetFailures: countSmallTargets(fixture.targets),
    overflowCount: countOverflows(fixture.container, fixture.elements),
    clickCount: countClicks(fixture.actions),
    timeMs: 100,
  };
}

const CONTAINER: Bounds = { x: 0, y: 0, width: 320, height: 240 };

const BASE_FIXTURE: DesignFixture = {
  colorPairs: [
    ['#999999', '#ffffff'], // fails 4.5 contrast threshold
    ['#111111', '#ffffff'],
  ],
  targets: [
    { width: 32, height: 32 }, // fails 44px touch target threshold
    { width: 48, height: 48 },
  ],
  container: CONTAINER,
  elements: [
    { x: 0, y: 0, width: 340, height: 40 }, // overflows container width
    { x: 16, y: 60, width: 200, height: 40 },
  ],
  actions: ['focus', 'click', 'click', 'click'],
};

const IMPROVED_FIXTURE: DesignFixture = {
  colorPairs: [
    ['#333333', '#ffffff'],
    ['#111111', '#ffffff'],
  ],
  targets: [
    { width: 48, height: 44 },
    { width: 52, height: 48 },
  ],
  container: CONTAINER,
  elements: [
    { x: 0, y: 0, width: 320, height: 40 },
    { x: 16, y: 60, width: 200, height: 40 },
  ],
  actions: ['focus', 'click', 'click'],
};

const REGRESSED_FIXTURE: DesignFixture = {
  ...IMPROVED_FIXTURE,
  targets: [
    { width: 36, height: 36 }, // shrinks touch target below 44px despite better contrast
    { width: 48, height: 48 },
  ],
  actions: ['focus', 'click', 'click', 'click', 'click'],
};

async function runCase(
  caseName: string,
  fixtures: { readonly a: DesignFixture; readonly b: DesignFixture },
  seed: number,
  engine: 'legacy' | 'graph',
  universeRoot: string,
  policy: ReturnType<typeof loadSimKitPolicy>,
) {
  const caseRoot = join(universeRoot, `case-${caseName}-${engine}-${seed}`);
  const aDir = join(caseRoot, 'side-a');
  const bDir = join(caseRoot, 'side-b');
  mkdirSync(aDir, { recursive: true });
  mkdirSync(bDir, { recursive: true });

  const result = await runSimKitAb({
    pack: 'desktop/SIMKIT-DESIGN-AB-METRIC-EVENT',
    world: 'desktop',
    a: { ref: aDir, env: { CASE: caseName, SIDE: 'a' } },
    b: { ref: bDir, env: { CASE: caseName, SIDE: 'b' } },
    seeds: [seed],
    engine,
    parent: caseRoot,
    policy,
    git: () => ({ status: 0, stdout: '0'.repeat(40) + '\n', stderr: '' }),
    runSide: async (side, dir) => {
      const metrics = measureDesignFixture(fixtures[side]);
      writeFileSync(join(dir, 'events.jsonl'), `${JSON.stringify({ kind: SIMKIT_METRIC_EVENT, data: metrics })}\n`);
      const parsed = readSceneMetrics(dir);
      return {
        runs: [{ scene: 'SIMKIT-DESIGN-AB-METRIC-EVENT', seed, engine, ok: true, dir, verdict: 'pass', expected: 'green', metrics: { hints: 0 } }],
        totals: { runs: 1, pass: 1, failures: 0, wallMs: 100, metrics: parsed },
      } as unknown as SimKitReceipt;
    },
  });
  return result.receipt;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIMKIT-DESIGN-AB-METRIC-EVENT',
    title: 'Processed metric events reach the A/B verdict',
    async run(ctx) {
      const policy = loadSimKitPolicy();
      const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';

      const improved = await runCase('improved', { a: BASE_FIXTURE, b: IMPROVED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);
      const regressed = await runCase('regressed', { a: IMPROVED_FIXTURE, b: REGRESSED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);
      const tied = await runCase('tied', { a: IMPROVED_FIXTURE, b: IMPROVED_FIXTURE }, ctx.seed, engine, ctx.universeRoot, policy);

      const actual = {
        improvedVerdict: improved.verdict,
        improvedInput: improved.axes?.input ?? null,
        regressedVerdict: regressed.verdict,
        regressedTouchDelta: regressed.axes?.input.touch_target_failures_delta ?? null,
        tiedVerdict: tied.verdict,
      };
      const expected = {
        improvedVerdict: 'b-better',
        improvedInput: {
          completion_a: 1,
          completion_b: 1,
          completion_delta: 0,
          hint_free_delta: 0,
          time_ratio: 1,
          time_axis: 0,
          time_from_metric: 1,
          contrast_failures_delta: -1,
          touch_target_failures_delta: -1,
          overflow_count_delta: -1,
          click_count_delta: -1,
          b_new_failures: 0,
        },
        regressedVerdict: 'b-regressed',
        regressedTouchDelta: 1,
        tiedVerdict: 'tie',
      };

      ctx.recorder.event('desktop.design-ab', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 3,
        completed: 3,
        hints: 0,
        tasks: 3,
        timeMs: 30,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          diff: JSON.stringify({ expected, actual }),
          reason: 'desktop design A/B metric verdict mismatch',
        };
      }
      return { ok: true, reason: 'processed design metric events reached expected A/B verdicts' };
    },
  },
];
