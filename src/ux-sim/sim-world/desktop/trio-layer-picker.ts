// TRIO-LAYER-PICKER: exercise the recipe caller using only synthetic devices.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createRecipeStore, recipeKey, runWithRecipe, type RecipeDriver, type ScreenLayer } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { runOutputFirstCard, cardWithRecipeResult, renderOutputCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIO-LAYER-PICKER', title: 'Choose the lowest usable layer',
  async run(ctx) {
    const store = createRecipeStore(join(ctx.universeRoot, 'trio-recipes'), 'synthetic-key');
    const request = { goal: 'Complete the task', target_app: 'Example' };
    const run = (layers: readonly ScreenLayer[], fail = false) => {
      let index = 0;
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          const order: ScreenLayer[] = ['api', 'dom', 'ax', 'pixel'];
          const available = order.slice(order.indexOf(layers[index]!));
          return { app: 'Example', title: 'Task', elements: index >= 3 ? [] : available.map(layer =>
            ({ layer, role: 'button', name: `Step ${index + 1}`, box: { x: 0, y: 0, w: 10, h: 10 } })) };
        },
        async perform() { index++; },
      };
      return runWithRecipe(request, { store, driver, now: () => 0, scenario: ctx.scenarioId,
        planner: async () => fail ? { ok: false, reason: 'Synthetic failure' } : { ok: true, lines: ['click 1 1', 'click 1 1', 'click 1 1'] } });
    };
    const first = await run(['pixel', 'pixel', 'pixel']);
    const firstCount = store.readScreenCount!(recipeKey(request.goal, request.target_app));
    const second = await run(['api', 'dom', 'ax']);
    const secondCount = store.readScreenCount!(recipeKey(request.goal, request.target_app));
    const failed = await run(['pixel', 'pixel', 'ax'], true);
    const failedCount = store.readScreenCount!(recipeKey(request.goal, request.target_app));
    const third = await run(['pixel', 'pixel', 'ax']);
    ctx.recorder.event('recipe-runs', { first: first.outcome, second: second.outcome, failed: failed.outcome, third: third.outcome, warning: third.screenWarning });
    if (first.outcome !== 'done' || first.screenWarning) return simWorldFailure(JSON.stringify(first), 'First run must finish without a comparison');
    if (second.outcome !== 'done' || second.screenWarning) return simWorldFailure(JSON.stringify(second), 'Second run must not increase screen use');
    const chosen = second.layerDecisions?.filter(d => d.phase === 'record');
    if (chosen?.map(d => d.selected).join(',') !== 'api,dom,ax' || chosen.some(d => !d.reason))
      return simWorldFailure('The preferred layer or reason is missing', 'Each step must pick the lowest available layer and explain why');
    if (failed.outcome !== 'failed') return simWorldFailure(JSON.stringify(failed), 'The interrupted run must fail');
    if (third.outcome !== 'done' || third.screenWarning !== 'This run used the screen 3 times, 2 more than last time')
      return simWorldFailure('Screen increase warning missing', 'The screen increase must be reported against the last finished run');
    if (firstCount !== 3 || secondCount !== 1 || failedCount !== 1)
      return simWorldFailure('Incorrect screen count', 'The counts must be 3 and 1; the failed run must not change them');
    const base = await runOutputFirstCard({ say: request.goal, app: request.target_app },
      { graph: 'scene', run: 'scene', node: 'scene' }, {
        focus: { current: () => 'unchanged' },
        provider: async () => ({ ok: true, outcome: 'done', result: { lines: [] } }),
      });
    const firstCard = renderOutputCard(cardWithRecipeResult(base, first));
    const secondCard = renderOutputCard(cardWithRecipeResult(base, second));
    const thirdCard = renderOutputCard(cardWithRecipeResult(base, third));
    if (firstCard.includes('more than last time') || secondCard.includes('more than last time'))
      return simWorldFailure('Unexpected comparison warning', 'First and second cards must not warn');
    if (!secondCard.includes('Step 1: api — First available layer') || !secondCard.includes('Step 2: dom — First available layer')
      || !secondCard.includes('Step 3: ax — First available layer'))
      return simWorldFailure('Card layer details are missing', 'Each card step must show its layer and reason');
    if (!thirdCard.includes('This run used the screen 3 times, 2 more than last time'))
      return simWorldFailure('Card screen warning is missing', 'An increase must be visible on the card');
    const events = readFileSync(join(ctx.universeRoot, 'trio-recipes', 'screen-step-events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (events.length !== 1 || events[0].event !== 'screen-steps-increased' || events[0].line !== third.screenWarning)
      return simWorldFailure('Screen increase event is missing', 'The increase must leave an event');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
    return { ok: true };
  },
}];
