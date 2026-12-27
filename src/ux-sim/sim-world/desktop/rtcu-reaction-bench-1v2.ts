import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRecipeStore, hitTest, recipeKey, runWithRecipe,
  type RecipeDriver, type RecipePlanner, type RecipeRunDeps, type ScreenView,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { renderReactionBench } from '../../../graph-runner/capability-providers/reaction-bench.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-REACTION-BENCH-1V2',
  title: 'First versus second reaction: stage latency, wrong targets, completion and zero replay LLM calls',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reaction-recipes');
    const store = createRecipeStore(dir, randomBytes(32).toString('hex'));
    const request = { goal: 'Export the note', target_app: 'Fixture notes' };
    let clock = 0, state = 0, plans = 0, wrongTargets = 0, inputs = 0, blocked = false;
    const view = (): ScreenView => ({ app: request.target_app, title: blocked ? 'Unexpected popup' : `Stage ${state}`,
      elements: state === 2 || blocked ? [] : [{ layer: 'ax', role: 'menuitem', name: state === 0 ? 'Export' : 'Save',
        box: { x: ctx.seed, y: 0, w: 10, h: 10 } }] });
    const driver: RecipeDriver = {
      mode: 'dry-run',
      async observe() { clock += 3; return view(); },
      async perform(line, step) {
        clock += 7;
        inputs++;
        const [, x, y] = line.split(' ').map(Number);
        const hit = hitTest(view(), x!, y!);
        if (!hit || hit.name !== (state === 0 ? 'Export' : 'Save') || hit.name !== step.target.name) wrongTargets++;
        else state++;
      },
    };
    const planner: RecipePlanner = async req => {
      plans++;
      clock += 100;
      if (blocked) {
        assert.equal(req.from?.title, 'Unexpected popup');
        return { ok: false, reason: 'Inspect the changed screen before retrying.' };
      }
      return { ok: true, lines: [`click ${ctx.seed + 5} 5`, `click ${ctx.seed + 5} 5`] };
    };
    // Promotion only reads runId in dry-run. Touching execution dependencies is a failure.
    const windows = new Proxy({ runId: ctx.scenarioId }, { get(target, key) {
      if (key === 'office') return undefined; // asked while proposing a card; no input
      assert.equal(key, 'runId', 'dry-run must not touch the live Windows hand');
      return target.runId;
    } }) as NonNullable<RecipeRunDeps['windows']>;
    const run = () => runWithRecipe(request, { store, driver, planner, now: () => clock, scenario: ctx.scenarioId, windows });
    const first = await run();
    assert.equal(first.outcome, 'done');
    assert.equal(first.path, 'model');
    assert.equal(first.modelCalls, 1);
    state = 0;
    const second = await run();
    assert.equal(second.outcome, 'done');
    assert.equal(second.path, 'recipe');
    assert.equal(second.modelCalls, 0);
    assert.equal(plans, 1);
    assert.equal(inputs, 4);
    assert.equal(wrongTargets, 0);
    const rows = store.reactions();
    assert.deepEqual(rows.map(r => [r.attempt, r.stages, r.ms, r.mismatches]), [
      [1, { plan: 100, observe: 9, perform: 14 }, 123, 0],
      [2, { plan: 0, observe: 9, perform: 14 }, 23, 0],
    ]);
    assert(rows.every(r => r.screenFallback === 'No supported API promotion; screen steps retained.'));
    const savedBench = readFileSync(join(dir, 'reaction-bench.md'), 'utf8');
    assert.deepEqual(rows.map(r => r.wrongTargets), [0, 0]);
    assert(savedBench.includes('| 1 | model | 100 | 9 | 14 | 123 | 1 | 0 | 0 | 100% (1/1) | No supported API promotion; screen steps retained. |'));
    assert(savedBench.includes('| 2 | recipe | 0 | 9 | 14 | 23 | 0 | 0 | 0 | 100% (1/1) | No supported API promotion; screen steps retained. |'));
    assert.equal(savedBench, renderReactionBench(rows));
    const table = renderReactionBench(rows.map(r => ({ ...r, wrongTargets })));
    assert(table.includes('| 2 | recipe | 0 | 9 | 14 | 23 | 0 | 0 | 0 | 100% (1/1) |'));
    ctx.recorder.event('rtcu.reaction.bench', { clock: 'synthetic-ms', table, samples: rows.length, wrongTargets });

    // A screen change stops replay before input; only the dry-run planner is called.
    state = 0;
    blocked = true;
    const changed = await run();
    assert.equal(changed.path, 'replan');
    assert.equal(changed.outcome, 'failed');
    assert.equal(plans, 2);
    assert.equal(inputs, 4);
    assert.equal(store.reactions().at(-1)?.mismatches, 1);
    assert(renderReactionBench(store.reactions()).includes('0% (0/1)'));

    // Altering a signed recipe is ordinary rejection testing, not an alternate replay path.
    blocked = false;
    const file = join(dir, `${recipeKey(request.goal, request.target_app)}.json`);
    const recipe = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ schema: 'recipe@1', kind: 'screen', ...recipe, sig: 'invalid' }));
    assert.equal(store.load(recipe.key), null);
    const refused = await run();
    assert.equal(refused.path, 'model');
    assert.equal(plans, 3);
    assert.equal(refused.outcome, 'done');
    assert.equal(wrongTargets, 0);
    ctx.recorder.event('rtcu.reaction.edges', { changed: changed.outcome, signature: 'replay refused',
      promotion: rows[1]!.screenFallback, wrongTargets, inputs });
    return { ok: true };
  },
}];
