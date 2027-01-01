import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';

const prs = [101, 102, 103, 104];
const head = (pr: number) => String(pr).padStart(40, 'a');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-89130149D7B5F1C853F2-REST-REMAINING',
  title: 'A hard budget defers unfinished PRs without duplicate answers',
  async run(ctx) {
    const root = join(ctx.universeRoot, `collect-${ctx.engine}-${ctx.seed}`);
    const dir = join(root, 'hard');
    mkdirSync(dir, { recursive: true });
    let now = 1_000_000;
    const run = (cacheDir: string, hardBudgetMs: number) => {
      const reads: number[] = [];
      const deps: CollectorDeps = {
        merged: new Map(prs.map(pr => [pr, 'm'.repeat(40)])),
        landedHead: head, cacheDir,
        prMeta: pr => ({ head: head(pr), files: ['src/x.ts'], title: `T${pr}`, body: null, headRef: null }),
        receipt: (pr, h) => {
          reads.push(pr); now += 50_000;
          return { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-x`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
        },
        security: () => [],
        budget: { budgetMs: 100_000, hardBudgetMs, carryMaxMs: 10_800_000, clock: () => now },
      };
      const facts = collectPrFacts(prs, deps);
      strictEqual(new Set(reads).size, reads.length, 'a PR must not be read twice in a pass');
      strictEqual(new Set(facts.keys()).size, facts.size, 'answers must have unique PRs');
      for (const [pr, fact] of facts) strictEqual(fact.landedHead, head(pr));
      return { reads, facts };
    };
    const first = run(dir, 100_000);
    deepStrictEqual(first.reads, [101, 102]);
    deepStrictEqual([...first.facts.keys()], [101]);
    const second = run(dir, 100_000);
    deepStrictEqual(second.reads, [102, 103]);
    strictEqual(second.facts.has(102), true);
    strictEqual(second.facts.has(103), false);
    strictEqual(second.facts.has(104), false);
    const third = run(dir, 100_000);
    deepStrictEqual(third.reads, [103, 104]);
    strictEqual(third.facts.has(103), true);
    strictEqual(third.facts.has(104), false);

    // Existing soft-budget behaviour: unread PRs are read, then cached facts rotate.
    const soft = join(root, 'soft');
    mkdirSync(soft, { recursive: true });
    now = 1_000_000;
    const initial = run(soft, 1_000_000);
    deepStrictEqual(initial.reads, [101, 102, 103, 104]);
    strictEqual(initial.facts.size, 4);
    now += 60_000;
    const next = run(soft, 1_000_000);
    deepStrictEqual(next.reads, [101, 102]);
    strictEqual(next.facts.get(104)?.carried, true);
    now += 60_000;
    deepStrictEqual(run(soft, 1_000_000).reads, [103, 104]);
    ctx.recorder.event('collect-budget-rotation', { hardReads: [first.reads, second.reads, third.reads], softReads: [initial.reads, next.reads] });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-63803-PROOF',
  title: 'Budget recovery honours the asynchronous scenario contract',
  async run(ctx) {
    const outcome = simWorldScenarios[0]!.run(ctx);
    strictEqual(outcome instanceof Promise, true, 'scenario must return a Promise');
    return await outcome;
  },
}];
