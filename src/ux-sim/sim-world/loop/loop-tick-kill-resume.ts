// LOOP-TICK-BUDGET-INCREMENTAL C2 — A checkpoint (done fingerprint + heartbeat + cursor) is written after every item:
// a tick process killed mid-walk keeps its done part and the next tick resumes — all 20 dirty items done within 2 ticks at budget 2 min.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  dirtyItems,
  loadTickBudgetPolicy,
  readTickProgress,
  runBudgetedTick,
  tickLiveness,
  writeTickProgress,
  type TickItem,
} from '../../../kit/loop-tick-budget/index.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-09T02:00:00Z');
const itemCostMs = 5_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-TICK-KILL-RESUME',
    title: 'Checkpoint per item survives kill and resumes within 2 ticks',
    async run(ctx) {
      try {
        const policy = loadTickBudgetPolicy('review-loop');
        assert.equal(policy.budgetMs, 120_000, 'review-loop budgetMs');
        assert.equal(policy.heartbeatStaleMs, 300_000, 'review-loop heartbeatStaleMs');

        const progressFile = join(ctx.universeRoot, 'tick-progress.json');
        const baseItems: TickItem[] = Array.from({ length: 700 }, (_, i) => ({
          key: `pr-${51000 + i}`,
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

        const items: TickItem[] = baseItems.map((item, idx) =>
          idx % 35 === 0 ? { ...item, fingerprint: `${item.fingerprint}-dirty`, rank: idx < 70 ? 0 : 2 } : item,
        );
        const expectedDirtyOrder = [
          'pr-51000', 'pr-51035', 'pr-51070', 'pr-51105', 'pr-51140',
          'pr-51175', 'pr-51210', 'pr-51245', 'pr-51280', 'pr-51315',
          'pr-51350', 'pr-51385', 'pr-51420', 'pr-51455', 'pr-51490',
          'pr-51525', 'pr-51560', 'pr-51595', 'pr-51630', 'pr-51665',
        ];
        assert.equal(expectedDirtyOrder.length, 20, 'expected 20 dirty items');

        // Tick 1 runs in a real child process and exits 137 on the 8th dirty item before completing it.
        const kitModulePath = resolve(import.meta.dir, '../../../kit/loop-tick-budget/index.ts');
        const workerScript = join(ctx.universeRoot, 'tick1-kill.ts');
        const itemsFile = join(ctx.universeRoot, 'items.json');
        writeFileSync(itemsFile, JSON.stringify(items));
        writeFileSync(
          workerScript,
          [
            `import { readFileSync } from 'node:fs';`,
            `import { loadTickBudgetPolicy, runBudgetedTick } from ${JSON.stringify(kitModulePath)};`,
            `const items = JSON.parse(readFileSync(${JSON.stringify(itemsFile)}, 'utf8'));`,
            `const policy = loadTickBudgetPolicy('review-loop');`,
            `let clock = ${T0};`,
            `let count = 0;`,
            `await runBudgetedTick({`,
            `  items,`,
            `  file: ${JSON.stringify(progressFile)},`,
            `  policy,`,
            `  tickId: 'tick-1-killed',`,
            `  now: () => clock,`,
            `  work: () => {`,
            `    count += 1;`,
            `    if (count === 8) process.exit(137);`,
            `    clock += ${itemCostMs};`,
            `  },`,
            `});`,
          ].join('\n'),
        );

        const proc = Bun.spawnSync(['bun', workerScript]);
        assert.equal(proc.exitCode, 137, `tick 1 must exit 137 (stderr: ${proc.stderr.toString()})`);

        const afterKill = readTickProgress(progressFile);
        assert(afterKill, 'checkpoint progress file must exist after mid-walk kill');
        assert.equal(afterKill.cursor, expectedDirtyOrder[7], 'cursor must point to interrupted 8th item');
        assert.equal(afterKill.processed, 7, '7 completed items must be checkpointed before kill');
        assert.equal(
          afterKill.heartbeatAt,
          new Date(T0 + 7 * itemCostMs).toISOString(),
          'heartbeatAt must reflect the 7th finished item',
        );
        const remainingAfterKill = dirtyItems(items, afterKill).map((item) => item.key);
        assert.equal(remainingAfterKill.length, 13, '13 dirty items remain after 7 kept');
        assert.deepEqual(remainingAfterKill, expectedDirtyOrder.slice(7), 'remaining order preserved from 8th item');

        // Tick 2 resumes in a fresh tick from the persisted checkpoint and finishes all remaining 13 items within budget.
        let clock = T0 + 10 * 60_000;
        const maxAgeObserved: number[] = [];
        const tick2 = await runBudgetedTick({
          items,
          file: progressFile,
          policy,
          tickId: 'tick-2-resume',
          now: () => clock,
          work: (item) => {
            const during = readTickProgress(progressFile);
            assert(during, 'progress checkpoint readable mid-item');
            assert.equal(during.cursor, item.key, 'cursor must record active item during walk');
            clock += itemCostMs;
            const liveness = tickLiveness(during, clock, policy);
            assert.equal(liveness.alive, true, 'tick must stay alive while items finish');
            if (liveness.ageMs !== null) maxAgeObserved.push(liveness.ageMs);
          },
        });

        const afterResume = readTickProgress(progressFile);
        assert(afterResume, 'final checkpoint readable after resume');
        ctx.recorder.event('loop-tick.kill-resume', {
          tick1Exit: proc.exitCode,
          keptDone: afterKill.processed,
          resumedProcessed: tick2.processed.length,
          remaining: tick2.deferred,
          maxHeartbeatAgeMs: Math.max(...maxAgeObserved),
        });

        assert.equal(tick2.processed.length, 13, 'tick 2 must finish all 13 remaining dirty items');
        assert.deepEqual(tick2.processed, expectedDirtyOrder.slice(7), 'tick 2 must resume exact order');
        assert.equal(tick2.dirty, 13, 'tick 2 dirty count');
        assert.equal(tick2.clean, 687, 'tick 2 clean count (680 + 7 kept)');
        assert.equal(tick2.deferred, 0, 'all 20 dirty items done within 2 ticks');
        assert.equal(tick2.backPressure, false, 'no back-pressure after drain');
        assert.equal(afterResume.cursor, null, 'cursor cleared after tick completes');
        assert.equal(typeof afterResume.endedAt, 'string', 'endedAt recorded on completion');
        assert.equal(dirtyItems(items, afterResume).length, 0, 'zero dirty items left after tick 2');
        assert.equal(Math.max(...maxAgeObserved) <= itemCostMs, true, 'heartbeat age never exceeded one item');

        return { ok: true };
      } catch (error) {
        const diff = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('loop-tick.kill-resume.regression', { diff });
        return { ok: false, diff };
      }
    },
  },
];
