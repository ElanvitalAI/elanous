import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactionRow, RecipeRunResult } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldScenarios as windowsScenes } from '../desktop/COEVO-WIN-RECIPE-LAYER-DOWN.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-RTCU-WIN-RECIPE-LAYER-DOWN-NEXT-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Windows API promotion earns a badge only with an applied receipt',
  async run(ctx) {
    // Reuse the real runWithRecipe → native gate → doctorRecipeFunction scene,
    // including approval denial, fingerprint refusal and ignored-input events.
    let receipts: Record<'first' | 'denied' | 'second' | 'mismatch' | 'uipi', RecipeRunResult>
      & { rejectedRows: ReactionRow[] } | undefined;
    let bench: { runId: string; rows: ReactionRow[] } | undefined;
    let ledger: { rows: { phase: string; cmdId: string }[] } | undefined;
    const result = await windowsScenes[0]!.run({ ...ctx, recorder: { ...ctx.recorder,
      event(name, data) {
        ctx.recorder.event(name, data);
        if (name === 'recipe.receipts') receipts = data as typeof receipts;
        if (name === 'recipe.bench') bench = data as typeof bench;
        if (name === 'recipe.screen') ledger = data as typeof ledger;
      },
    } });
    assert.deepEqual(result, { ok: true });
    assert(receipts && bench && ledger, 'The production entry point must emit proof');
    const receipt = receipts.second.apiReceipt;
    assert.deepEqual(receipt, {
      badge: 'Verified .NET API', step: 1,
      recipeId: receipts.first.recipe!.id, runId: bench.runId,
      cmdId: bench.runId + '-2', method: 'System.Windows.Automation.InvokePattern.Invoke',
      verification: 'UIA postcondition confirmed',
    });
    assert.deepEqual(bench.rows[1]!.apiReceipt, receipt);
    assert(ledger.rows.some(row => row.phase === 'applied' && row.cmdId === receipt!.cmdId));
    for (const run of [receipts.first, receipts.denied, receipts.mismatch, receipts.uipi])
      assert.equal(run.apiReceipt, undefined, 'Unexecuted or unconfirmed steps must not earn a badge');
    assert(receipts.rejectedRows.every(row => !row.apiReceipt));
    const markdown = readFileSync(join(ctx.universeRoot, 'recipes', 'reaction-bench.md'), 'utf8');
    assert(markdown.includes('Verified .NET API · step 1'));
    assert(markdown.includes(receipt!.cmdId));
    assert(markdown.includes(receipt!.recipeId));
    ctx.recorder.event('promotion.verified', { ...receipt });
    // Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows
    // lifecycle, inherited-fd): n/a; this change adds no process lifecycle code.
    return { ok: true };
  },
}];
