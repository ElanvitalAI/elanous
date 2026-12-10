// LOOP-TICK-BUDGET-INCREMENTAL C1 — A loop tick walks only DIRTY items in priority order (P0 -> train ask -> oldest)
// inside the time budget of graphs/policies/loop-tick-budget.yaml: 700 open items with 20 dirty walk 20, never 700.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  dirtyItems,
  loadTickBudgetPolicy,
  readTickProgress,
  runBudgetedTick,
  writeTickProgress,
  type TickItem,
} from '../../../kit/loop-tick-budget/index.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-09T01:00:00Z');
const itemCostMs = 5_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-TICK-DIRTY-ONLY',
    title: 'Walks only dirty items in priority order inside tick budget',
    async run(ctx) {
      try {
        const policy = loadTickBudgetPolicy('review-loop');
        assert.equal(policy.budgetMs, 120_000, 'review-loop budgetMs');
        assert.equal(policy.heartbeatStaleMs, 300_000, 'review-loop heartbeatStaleMs');
        assert.equal(policy.backPressureAfterTicks, 2, 'review-loop backPressureAfterTicks');

        const progressFile = join(ctx.universeRoot, 'tick-progress.json');
        const baseItems: TickItem[] = Array.from({ length: 700 }, (_, i) => ({
          key: `pr-${50000 + i}`,
          fingerprint: `fp-v1-${i}`,
          rank: 2,
          since: new Date(T0 - (700 - i) * 60_000).toISOString(),
        }));

        writeTickProgress(progressFile, {
          v: 1,
          tickId: 'seed-clean',
          startedAt: new Date(T0 - 60_000).toISOString(),
          heartbeatAt: new Date(T0 - 60_000).toISOString(),
          done: Object.fromEntries(baseItems.map((item) => [item.key, item.fingerprint])),
          cursor: null,
          processed: 0,
          dirty: 0,
          deferred: 0,
          deferredTicks: 0,
        });

        // 20 dirty items out of 700: 2 P0 (rank 0), 3 train-ask (rank 1), 15 regular (rank 2), spread across indices.
        const dirtyRanks = new Map<number, number>([
          [690, 0], // newest index, P0 -> must still go first (older since of the two P0s goes before 695)
          [695, 0],
          [500, 1], // train ask
          [540, 1],
          [580, 1],
          [10, 2],
          [40, 2],
          [70, 2],
          [100, 2],
          [130, 2],
          [160, 2],
          [190, 2],
          [220, 2],
          [250, 2],
          [280, 2],
          [310, 2],
          [340, 2],
          [370, 2],
          [400, 2],
          [430, 2],
        ]);

        const items: TickItem[] = baseItems.map((item, idx) => {
          const rank = dirtyRanks.get(idx);
          if (rank === undefined) return item;
          return { ...item, fingerprint: `${item.fingerprint}-dirty`, rank };
        });

        const expectedOrder = [
          'pr-50690', 'pr-50695',
          'pr-50500', 'pr-50540', 'pr-50580',
          'pr-50010', 'pr-50040', 'pr-50070', 'pr-50100', 'pr-50130',
          'pr-50160', 'pr-50190', 'pr-50220', 'pr-50250', 'pr-50280',
          'pr-50310', 'pr-50340', 'pr-50370', 'pr-50400', 'pr-50430',
        ];
        const cleanKeys = new Set(baseItems.filter((_, idx) => !dirtyRanks.has(idx)).map((item) => item.key));

        let clock = T0;
        const walked: string[] = [];
        const tick1 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: 'tick-1',
          now: () => clock,
          work: (item) => {
            walked.push(item.key);
            clock += itemCostMs;
          },
        });

        ctx.recorder.event('loop-tick.dirty-only', {
          walked: walked.length,
          clean: tick1.clean,
          deferred: tick1.deferred,
          firstFive: walked.slice(0, 5),
        });

        assert.equal(walked.length, 20, 'must walk exactly 20 dirty items');
        assert.equal(tick1.processed.length, 20, 'processed count');
        assert.equal(tick1.dirty, 20, 'dirty count');
        assert.equal(tick1.clean, 680, 'clean count');
        assert.equal(tick1.deferred, 0, 'deferred count');
        assert.equal(tick1.backPressure, false, 'no back-pressure when 20 fit 120s budget');
        assert.equal(walked.some((key) => cleanKeys.has(key)), false, 'clean items must never be walked');
        assert.deepEqual(walked, expectedOrder, 'walk order must be P0 -> train ask -> oldest');

        const walkedTick2: string[] = [];
        const tick2 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: 'tick-2',
          now: () => clock,
          work: (item) => {
            walkedTick2.push(item.key);
            clock += itemCostMs;
          },
        });

        assert.equal(walkedTick2.length, 0, 'unchanged second tick walks 0 items');
        assert.equal(tick2.dirty, 0, 'second tick dirty count');
        assert.equal(tick2.clean, 700, 'second tick clean count');
        assert.equal(dirtyItems(items, readTickProgress(progressFile)).length, 0, 'no dirty items remain');

        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('loop-tick.dirty-only.regression', { diff });
        return { ok: false, diff };
      }
    },
  },
];
