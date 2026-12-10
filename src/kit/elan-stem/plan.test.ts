// ELAN-HSC-POOL-3 — planner tests verifying zero heavy-lineage cells without demand and idle shrinkage to policy minimum.
import { describe, expect, test } from 'bun:test';
import { planBoundedPoolChanges, type StemCell } from './plan.js';
import { parseAndValidateHematopoiesisPolicy } from './policy.js';

const { stem: policy } = parseAndValidateHematopoiesisPolicy();
const T0 = Date.UTC(2026, 11, 8, 18, 0);
const makeCell = (id: string, lineage = 'stem', jobs = 0, hostClass = 'fleet'): StemCell => ({
  id,
  lineage,
  host: `${hostClass}-${id}`,
  hostClass,
  jobs,
});

describe('ELAN-HSC-POOL-3: planBoundedPoolChanges', () => {
  test('zero demand yields zero heavy-lineage cells and shrinks idle stem + heavy cells to policy minimum', () => {
    const cells = [
      makeCell('stem-1'),
      makeCell('stem-2'),
      makeCell('stem-3'),
      makeCell('pwa-idle', 'pwa-build'),
      makeCell('browser-idle', 'browser'),
      makeCell('sim-idle', 'sim'),
    ];
    const idleResult = planBoundedPoolChanges({
      policy,
      signals: {},
      cells,
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: T0 - policy.idleZeroMinutes * 60_000,
    });

    expect(idleResult.heavyLineages).toEqual(['pwa-build', 'browser', 'sim']);
    expect(idleResult.heavyTargetTotal).toBe(0);
    expect(idleResult.plan.targets).toEqual({
      stem: policy.lineages.stem!.min,
      'pwa-build': 0,
      browser: 0,
      sim: 0,
    });
    expect(idleResult.totalSpawned).toBe(0);
    expect(idleResult.plan.shrink).toEqual(['stem-1', 'stem-2', 'pwa-idle', 'browser-idle', 'sim-idle']);
    expect(idleResult.idleShrunk).toBe(5);
    expect(idleResult.byLineage.stem).toEqual({
      current: 3,
      busy: 0,
      target: policy.lineages.stem!.min,
      spawned: 0,
      shrunkIds: ['stem-1', 'stem-2'],
    });
    for (const heavy of idleResult.heavyLineages) {
      expect(idleResult.byLineage[heavy]!.target).toBe(0);
      expect(idleResult.byLineage[heavy]!.spawned).toBe(0);
    }

    const startupResult = planBoundedPoolChanges({
      policy,
      signals: {},
      cells: [],
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: null,
    });
    expect(startupResult.heavyTargetTotal).toBe(0);
    expect(startupResult.plan.targets).toEqual({ stem: policy.lineages.stem!.min, 'pwa-build': 0, browser: 0, sim: 0 });
    expect(startupResult.plan.spawn).toEqual([{ lineage: 'stem', n: policy.lineages.stem!.min }]);
  });

  test('idle grace window preserves idle cells before idle_zero_minutes elapses, and busy cells are never shrunk', () => {
    const cells = [
      makeCell('stem-idle-1'),
      makeCell('stem-idle-2'),
      makeCell('browser-busy', 'browser', 1),
      makeCell('browser-idle', 'browser', 0),
    ];

    const warmHold = planBoundedPoolChanges({
      policy,
      signals: {},
      cells,
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: T0 - (policy.idleZeroMinutes - 1) * 60_000,
    });
    expect(warmHold.plan.shrink).toEqual([]);
    expect(warmHold.byLineage.stem!.target).toBe(2);
    expect(warmHold.byLineage.browser!.target).toBe(2);

    const idleExpired = planBoundedPoolChanges({
      policy,
      signals: {},
      cells,
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: T0 - policy.idleZeroMinutes * 60_000,
    });
    expect(idleExpired.plan.shrink).toEqual(['stem-idle-1', 'browser-idle']);
    expect(idleExpired.byLineage.browser).toEqual({
      current: 2,
      busy: 1,
      target: 1,
      spawned: 0,
      shrunkIds: ['browser-idle'],
    });
  });

  test('demand signals bound spawning by lineage max, hostRoom, budgetRoom, and refuse_hosts', () => {
    const bounded = planBoundedPoolChanges({
      policy,
      signals: {
        needs_merge: 100,
        pwa_build_requests: 5,
        browser_requests: 5,
        sim_requests: 5,
      },
      cells: [],
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: T0,
      hostRoom: 4,
      budgetRoom: 6,
    });
    expect(bounded.totalSpawned).toBe(4);
    expect(bounded.plan.spawn).toEqual([{ lineage: 'stem', n: 4 }]);
    expect(bounded.heavyTargetTotal).toBe(0);

    const perLineageMax = planBoundedPoolChanges({
      policy,
      signals: { pwa_build_requests: 10, browser_requests: 1, sim_requests: 10 },
      cells: [makeCell('hq-cell', 'stem', 0, 'hq')],
      jobs: [],
      history: [],
      nowMs: T0,
      lastDemandMs: T0,
      hostRoom: 10,
      budgetRoom: 10,
    });
    expect(perLineageMax.plan.refuse.map((r) => r.cellId)).toEqual(['hq-cell']);
    expect(perLineageMax.plan.targets).toEqual({
      stem: policy.lineages.stem!.min,
      'pwa-build': policy.lineages['pwa-build']!.max,
      browser: 1,
      sim: policy.lineages.sim!.max,
    });
    expect(perLineageMax.heavyTargetTotal).toBe(policy.lineages['pwa-build']!.max + 1 + policy.lineages.sim!.max);

    expect(() =>
      planBoundedPoolChanges({
        policy,
        signals: { needs_merge: -1 },
        cells: [],
        jobs: [],
        history: [],
        nowMs: T0,
        lastDemandMs: T0,
      }),
    ).toThrow('Invalid cytokine signal needs_merge');
    expect(() =>
      planBoundedPoolChanges({
        policy,
        signals: { needs_merge: Number.NaN },
        cells: [],
        jobs: [],
        history: [],
        nowMs: T0,
        lastDemandMs: T0,
      }),
    ).toThrow('Invalid cytokine signal needs_merge');
  });

  test('runaway differentiation past runaway_max in runaway_window_min is refused', () => {
    const history = Array.from({ length: policy.runawayMax }, (_, i) => ({
      at: T0 - (i + 1) * 60_000,
      recipe: 'smart-merge',
      input: 'pr:42',
    }));
    const result = planBoundedPoolChanges({
      policy,
      signals: { needs_merge: 1 },
      cells: [makeCell('stem-ready')],
      jobs: [{ recipe: 'smart-merge', input: 'pr:42' }],
      history,
      nowMs: T0,
      lastDemandMs: T0,
    });
    expect(result.plan.differentiate).toEqual([]);
    expect(result.plan.refuse.some((r) => r.why.includes('runaway'))).toBe(true);
  });
});
