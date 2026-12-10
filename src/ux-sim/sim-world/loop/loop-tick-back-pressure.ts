// LOOP-TICK-BUDGET-INCREMENTAL — E1: dirty set larger than budget for back_pressure_after_ticks raises one line; drained ticks clear it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  backPressureLine,
  loadTickBudgetPolicy,
  readTickProgress,
  runBudgetedTick,
  type TickItem,
} from '../../../kit/loop-tick-budget/index.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-09T01:00:00Z');
const itemCostMs = 6_000; // 6 s per item -> 20 items fit the 120 s review-loop budget

function makeDirtyItems(count: number, seedOffset: number): TickItem[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `pr-${60000 + i}`,
    fingerprint: `fp-${seedOffset}-${i}`,
    rank: i < 2 ? 0 : 2,
    since: new Date(T0 - (count - i) * 60_000).toISOString(),
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-TICK-BACK-PRESSURE',
    title: 'dirty set larger than budget raises and clears back-pressure',
    async run(ctx) {
      try {
        const policy = loadTickBudgetPolicy('review-loop');
        assert.equal(policy.budgetMs, 120_000);
        assert.equal(policy.backPressureAfterTicks, 2);

        const progressFile = join(ctx.universeRoot, 'tick-progress.json');
        const items = makeDirtyItems(50, ctx.seed);
        let clock = T0;
        const work = () => {
          clock += itemCostMs;
        };

        const tick1 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: `bp-s${ctx.seed}-t1`,
          now: () => clock,
          work,
        });
        const line1 = backPressureLine('review-loop', tick1);
        ctx.recorder.event('loop-tick.back-pressure', {
          tick: 1,
          dirty: tick1.dirty,
          processed: tick1.processed.length,
          deferred: tick1.deferred,
          deferredTicks: tick1.deferredTicks,
          backPressure: tick1.backPressure,
          line: line1,
        });
        assert.equal(tick1.dirty, 50);
        assert.equal(tick1.processed.length, 20);
        assert.equal(tick1.deferred, 30);
        assert.equal(tick1.deferredTicks, 1);
        assert.equal(tick1.backPressure, false);
        assert.equal(line1, null);

        clock += 60_000;
        const tick2 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: `bp-s${ctx.seed}-t2`,
          now: () => clock,
          work,
        });
        const line2 = backPressureLine('review-loop', tick2);
        const persistedAfter2 = readTickProgress(progressFile);
        ctx.recorder.event('loop-tick.back-pressure', {
          tick: 2,
          dirty: tick2.dirty,
          processed: tick2.processed.length,
          deferred: tick2.deferred,
          deferredTicks: tick2.deferredTicks,
          backPressure: tick2.backPressure,
          line: line2,
        });
        assert.equal(tick2.dirty, 30);
        assert.equal(tick2.processed.length, 20);
        assert.equal(tick2.deferred, 10);
        assert.equal(tick2.deferredTicks, 2);
        assert.equal(tick2.backPressure, true);
        assert.equal(
          line2,
          '[review-loop · back-pressure] dirty 30 · fit 20/tick · left 10 · 2 ticks in a row — add capacity or lower intake',
        );
        assert.equal(persistedAfter2?.deferredTicks, 2);
        assert.equal(persistedAfter2?.deferred, 10);

        clock += 60_000;
        const tick3 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: `bp-s${ctx.seed}-t3`,
          now: () => clock,
          work,
        });
        const line3 = backPressureLine('review-loop', tick3);
        const persistedAfter3 = readTickProgress(progressFile);
        ctx.recorder.event('loop-tick.back-pressure', {
          tick: 3,
          dirty: tick3.dirty,
          processed: tick3.processed.length,
          deferred: tick3.deferred,
          deferredTicks: tick3.deferredTicks,
          backPressure: tick3.backPressure,
          line: line3,
        });
        assert.equal(tick3.dirty, 10);
        assert.equal(tick3.processed.length, 10);
        assert.equal(tick3.deferred, 0);
        assert.equal(tick3.deferredTicks, 0);
        assert.equal(tick3.backPressure, false);
        assert.equal(line3, null);
        assert.equal(persistedAfter3?.deferredTicks, 0);
        assert.equal(persistedAfter3?.deferred, 0);

        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('loop-tick.back-pressure.fail', { diff });
        return { ok: false, diff, reason: diff };
      }
    },
  },
];
