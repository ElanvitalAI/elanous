// HEMATOPOIESIS-POOL — Signals bound spawning and idle shrinkage (ELAN-HSC-POOL-3).
import { isDeepStrictEqual } from 'node:util';
import { planBoundedPoolChanges, type StemCell } from '../../../kit/elan-stem/plan.js';
import { parseAndValidateHematopoiesisPolicy } from '../../../kit/elan-stem/policy.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const BASE_MS = Date.UTC(2026, 11, 8, 18, 0);
const cell = (id: string, lineage = 'stem', jobs = 0, hostClass = 'fleet'): StemCell => ({
  id,
  lineage,
  host: `${hostClass}-${id}`,
  hostClass,
  jobs,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEMATOPOIESIS-POOL',
    title: 'Signals bound spawning and idle shrinkage',
    async run(ctx) {
      const { stem: policy } = parseAndValidateHematopoiesisPolicy();
      const nowMs = BASE_MS + ctx.seed * 60_000;

      // Phase 1: demand grows within host/budget/lineage caps; hq refuse_hosts cells are rejected.
      const growth = planBoundedPoolChanges({
        policy,
        signals: { needs_merge: 4, browser_requests: 5, sim_requests: 1 },
        cells: [cell('hq-rejected', 'stem', 0, policy.refuseHosts[0]!)],
        jobs: [],
        history: [],
        nowMs,
        lastDemandMs: nowMs,
        hostRoom: 6,
        budgetRoom: 5,
      });

      // Phase 2: zero demand for idle_zero_minutes yields zero heavy cells and shrinks idle stem + heavy cells to min.
      const zeroIdle = planBoundedPoolChanges({
        policy,
        signals: {},
        cells: [
          cell('stem-1'),
          cell('stem-2'),
          cell('stem-3'),
          cell('pwa-idle', 'pwa-build'),
          cell('browser-idle', 'browser'),
          cell('sim-idle', 'sim'),
        ],
        jobs: [],
        history: [],
        nowMs: nowMs + policy.idleZeroMinutes * 60_000,
        lastDemandMs: nowMs,
      });

      const actual = {
        growthTargets: growth.plan.targets,
        growthSpawnTotal: growth.totalSpawned,
        refusedHq: growth.plan.refuse.map((r) => r.cellId),
        zeroHeavyTotal: zeroIdle.heavyTargetTotal,
        zeroTargets: zeroIdle.plan.targets,
        zeroShrunk: zeroIdle.plan.shrink,
      };
      const expected = {
        growthTargets: { stem: 4, 'pwa-build': 0, browser: 1, sim: 0 },
        growthSpawnTotal: 5,
        refusedHq: ['hq-rejected'],
        zeroHeavyTotal: 0,
        zeroTargets: { stem: 1, 'pwa-build': 0, browser: 0, sim: 0 },
        zeroShrunk: ['stem-1', 'stem-2', 'pwa-idle', 'browser-idle', 'sim-idle'],
      };

      ctx.recorder.event('land.hematopoiesis-pool', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 2,
        hints: 0,
        tasks: 2,
        timeMs: 15,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          diff: JSON.stringify({ expected, actual }),
          reason: 'hematopoiesis-pool bounded plan mismatch',
        };
      }
      return { ok: true, reason: 'bounded signal spawning and zero-demand idle shrinkage verified' };
    },
  },
];
