// LOOP-TICK-BUDGET-INCREMENTAL — E2: failing item is not marked done (walked again next tick) and the walk goes on.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  dirtyItems,
  loadTickBudgetPolicy,
  readTickProgress,
  runBudgetedTick,
  type TickItem,
} from '../../../kit/loop-tick-budget/index.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-09T02:00:00Z');
const itemCostMs = 5_000; // 5 s per item -> all 20 fit the 120 s budget

function makeItems(count: number, seedOffset: number): TickItem[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `pr-${61000 + i}`,
    fingerprint: `fp-${seedOffset}-${i}`,
    rank: i < 2 ? 0 : 2,
    since: new Date(T0 - (count - i) * 60_000).toISOString(),
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-TICK-FAILED-ITEM-RETRY',
    title: 'failing item is not marked done and walk continues',
    async run(ctx) {
      try {
        const policy = loadTickBudgetPolicy('review-loop');
        assert.equal(policy.budgetMs, 120_000);

        const progressFile = join(ctx.universeRoot, 'tick-progress.json');
        const items = makeItems(20, ctx.seed);
        const failIdx = 2 + Math.floor(ctx.random() * 10);
        const badItem = items[failIdx]!;

        let clock = T0;
        const walkedTick1: string[] = [];
        const erroredTick1: string[] = [];
        const tick1 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: `retry-s${ctx.seed}-t1`,
          now: () => clock,
          work: (item) => {
            walkedTick1.push(item.key);
            clock += itemCostMs;
            if (item.key === badItem.key) {
              throw new Error(`synthetic item failure on ${item.key}`);
            }
          },
          onError: (item) => {
            erroredTick1.push(item.key);
          },
        });

        const dirtyAfterTick1 = dirtyItems(items, readTickProgress(progressFile));
        const progressAfter1 = readTickProgress(progressFile);
        ctx.recorder.event('loop-tick.failed-item-retry', {
          tick: 1,
          badKey: badItem.key,
          walked: walkedTick1.length,
          succeeded: tick1.processed.length,
          errored: erroredTick1,
          remainingDirty: dirtyAfterTick1.map((i) => i.key),
        });

        assert.equal(walkedTick1.length, 20);
        assert.deepEqual(erroredTick1, [badItem.key]);
        assert.equal(tick1.dirty, 20);
        assert.equal(tick1.processed.length, 19);
        assert.equal(tick1.processed.includes(badItem.key), false);
        assert.equal(progressAfter1?.done[badItem.key], undefined);
        assert.deepEqual(
          dirtyAfterTick1.map((i) => i.key),
          [badItem.key],
        );

        clock += 60_000;
        const walkedTick2: string[] = [];
        const tick2 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: `retry-s${ctx.seed}-t2`,
          now: () => clock,
          work: (item) => {
            walkedTick2.push(item.key);
            clock += itemCostMs;
          },
        });

        const dirtyAfterTick2 = dirtyItems(items, readTickProgress(progressFile));
        const progressAfter2 = readTickProgress(progressFile);
        ctx.recorder.event('loop-tick.failed-item-retry', {
          tick: 2,
          badKey: badItem.key,
          walked: walkedTick2,
          succeeded: tick2.processed,
          clean: tick2.clean,
          remainingDirty: dirtyAfterTick2.length,
        });

        assert.deepEqual(walkedTick2, [badItem.key]);
        assert.equal(tick2.dirty, 1);
        assert.equal(tick2.clean, 19);
        assert.deepEqual([...tick2.processed], [badItem.key]);
        assert.equal(progressAfter2?.done[badItem.key], badItem.fingerprint);
        assert.equal(dirtyAfterTick2.length, 0);

        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('loop-tick.failed-item-retry.fail', { diff });
        return { ok: false, diff, reason: diff };
      }
    },
  },
];
