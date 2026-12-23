import assert from 'node:assert/strict';
import pack from '../../worlds/packs/desktop/rtcu-recipe-replay-next.yaml';

import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import {
  createRecipeStore, plannerFromProvider, runWithRecipe,
  type RecipeDriver, type RecipeRunDeps, type ScreenView,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

const sceneId = pack.scenarios[0].id;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: sceneId,
  title: 'Changed UI repairs once, then replays without the model',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'recipes');
    const store = createRecipeStore(dir, randomBytes(32).toString('hex'));
    const { host, session, calls } = fakeBrain();
    const request = { goal: 'Finish the fixture task', target_app: 'FixtureApp' };
    let changed = false, done = false, inputs = 0;
    const view = (): ScreenView => ({
      app: request.target_app,
      title: done ? 'Finished' : changed && ctx.seed % 2 === 0 ? 'Updated task' : 'Task',
      elements: done ? [] : [{ layer: 'ax', role: 'button',
        name: changed ? 'Finish task' : 'Finish', box: { x: changed ? 40 : 0, y: 0, w: 20, h: 20 } }],
    });
    const driver: RecipeDriver = {
      mode: 'dry-run', observe: async () => view(),
      async perform(line, step) {
        assert.equal(step.target.name, changed ? 'Finish task' : 'Finish');
        assert.equal(line, changed ? 'click 50 10' : 'click 10 10');
        inputs++;
        done = true;
      },
    };
    const modelCalls = () => calls.filter(c => c.name === 'freefall_run_task').length;
    session.commands = async () => [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
      data: { cmds: [{ cmd_id: 'recipe:tail:1', line: changed ? 'click 50 10' : 'click 10 10', mode: 'dry-run' }] } }];
    const provider = createComputerUseProvider(host);
    const planner = plannerFromProvider(async context => {
      const before = inputs;
      assert(context.input && typeof context.input === 'object' && 'mode' in context.input);
      assert.equal(context.input.mode, 'dry-run');
      const result = await provider(context);
      assert.equal(inputs, before, 'planning must not send screen input');
      return result;
    }, { graphId: sceneId, runId: String(ctx.seed), nodeId: sceneId });
    const deps: RecipeRunDeps = { store, driver, planner, now: () => 0, scenario: sceneId };
    const run = () => { done = false; return runWithRecipe(request, deps); };
    const repairs = () => readFileSync(join(dir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

    const first = await run();
    assert.equal(first.outcome, 'done');
    assert.equal(first.modelCalls, 1);
    assert.equal(first.recipeSaved, true);
    changed = true; // Synthetic UI event at the production runWithRecipe entry point.
    const second = await run();
    assert.equal(second.outcome, 'done');
    assert.equal(second.path, 'replan');
    assert.equal(second.modelCalls, 1);
    assert.equal(second.mismatch?.why, ctx.seed % 2 === 0 ? 'screen title differs' : 'target missing');
    assert.equal(second.repair?.action, 'replanned');
    assert.equal(second.repair?.nextRevision, 2);
    assert.equal(repairs().length, 1);
    assert.equal(repairs()[0].recipeId, first.recipe!.id);
    assert.equal(repairs()[0].nextRecipeId, second.recipe!.id);
    assert.equal(repairs()[0].step, 1);
    const beforeThird = modelCalls();
    const third = await run();
    assert.equal(third.outcome, 'done');
    assert.equal(third.path, 'recipe');
    assert.equal(third.modelCalls, 0);
    assert.equal(modelCalls(), beforeThird);
    assert.equal(third.repair, undefined);
    assert.equal(repairs().length, 1);
    assert.equal(inputs, 3);
    assert.deepEqual(store.reactions().map(r => [r.path, r.modelCalls]), [['model', 1], ['replan', 1], ['recipe', 0]]);
    const beforeRepeat = store.reactions().length;
    assert.equal((await run()).modelCalls, 0);
    assert.equal(store.reactions().length - beforeRepeat, 1, 'one reaction per repeat');

    // Failed promotion retains the signed screen recipe; it never falls through to an unapproved click.
    const screenRecipe = readFileSync(join(dir, `${third.recipe!.key}.json`), 'utf8');
    const beforeApi = inputs;
    const api = await runWithRecipe(request, { ...deps, driver: { ...driver, mode: 'drive' }, windows: {
      runId: 'promotion', allowedApps: [request.target_app], signal: new AbortController().signal,
      host: {} as NonNullable<RecipeRunDeps['windows']>['host'],
      runtime: {} as NonNullable<RecipeRunDeps['windows']>['runtime'],
      approve: async () => { throw Error('Synthetic promotion unavailable'); },
    } });
    assert.equal(api.outcome, 'failed');
    assert.equal(api.repair?.action, 'screen-retained');
    assert.equal(api.modelCalls, 0);
    assert.equal(inputs, beforeApi);
    assert.equal(repairs().length, 2);
    assert.equal(repairs()[1].reason, 'API replay was not confirmed; signed screen steps retained');
    assert.equal(readFileSync(join(dir, `${third.recipe!.key}.json`), 'utf8'), screenRecipe);
    assert.equal((await run()).modelCalls, 0);

    // Functional integrity check: malformed signature must refuse cached replay.
    const file = join(dir, `${third.recipe!.key}.json`);
    writeFileSync(file, JSON.stringify({ schema: 'recipe@1', kind: 'screen', ...third.recipe, sig: 'invalid' }));
    assert.equal(store.load(third.recipe!.key), null);
    const invalid = await run();
    assert.equal(invalid.path, 'model');
    assert.equal(invalid.modelCalls, 1);
    assert.equal(repairs().length, 2);

    // An unavailable re-planner leaves the prior revision and a review handoff, not a successful repair.
    changed = false;
    done = false;
    const beforeFailed = inputs;
    const failed = await runWithRecipe(request, { ...deps, planner: async () => ({ ok: false, reason: 'Unavailable' }) });
    assert.equal(failed.outcome, 'failed');
    assert.equal(failed.repair?.action, 'review-required');
    assert.equal(failed.repair?.nextRevision, undefined);
    assert.equal(store.load(invalid.recipe!.key)?.id, invalid.recipe!.id);
    assert.equal(inputs, beforeFailed);
    assert.equal(repairs().length, 3);
    ctx.recorder.event('rtcu.recipe.repair', { seed: ctx.seed, replanCalls: second.modelCalls,
      repairRows: 1, thirdRunModelCalls: third.modelCalls, promotion: api.repair?.action, failed: failed.repair?.action });
    return { ok: true };
  },
}];
