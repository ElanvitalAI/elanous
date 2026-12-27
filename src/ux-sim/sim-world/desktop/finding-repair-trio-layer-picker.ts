// Exercise the shipped card entry with synthetic planner and dry-run device boundaries.
import { join } from 'node:path';
import { createRecipeStore, type RecipeDriver, type ScreenLayer } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { runOutputFirstCard, renderOutputCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldDeviceContext } from '../types.js';

export async function checkOrdinaryCards(ctx: SimWorldDeviceContext) {
  const store = createRecipeStore(join(ctx.universeRoot, 'ordinary-recipes'), 'synthetic-key');
  const instruction = { say: 'Complete the task', app: 'Example' };
  const recipeHost = {
    gateway: { key: 'fixture-only', baseUrl: 'http://localhost/v1', model: 'fixture' },
    policy: { timeoutMs: 5000, pollMs: 1 },
    async bind() { throw new Error('recipe preview must not bind a computer-use session'); },
  };
  const run = async (layers: readonly ScreenLayer[], id: string) => {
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
    return runOutputFirstCard(instruction, { graph: 'scene', run: id, node: 'hand' }, {
      host: { ...recipeHost, recipeStore: store, recipeDriver: driver }, focus: { current: () => 'unchanged' },
      provider: async () => ({ ok: true, outcome: 'done', result: { lines: ['click 1 1', 'click 1 1', 'click 1 1'] } }),
    });
  };
  const first = await run(['pixel', 'pixel', 'pixel'], 'first');
  const second = await run(['api', 'dom', 'ax'], 'second');
  const third = await run(['pixel', 'pixel', 'ax'], 'third');
  const firstText = renderOutputCard(first), secondText = renderOutputCard(second), thirdText = renderOutputCard(third);
  const expectedDetails = ['Step 1: api — First available layer', 'Step 2: dom — First available layer', 'Step 3: ax — First available layer'];
  const warning = 'This run used the screen 3 times, 2 more than last time';
  const problem = [first, second, third].some(c => c.status !== 'done') ? 'all three cards done'
    : firstText.includes('more than last time') || secondText.includes('more than last time') ? 'no warning on first or second card'
    : expectedDetails.some(detail => !secondText.includes(detail)) ? `second card includes ${expectedDetails.join('; ')}`
    : !thirdText.includes(warning) ? `third card includes ${warning}` : null;
  if (problem) return simWorldFailure(`Expected ${problem}; observed statuses ${[first, second, third].map(c => c.status).join(',')}, second details ${JSON.stringify(second.evidence.layerDetails ?? [])}, third warning ${JSON.stringify(third.evidence.screenWarning ?? null)}`, `Expected ${problem}`);
  let calls = 0;
  const refused = await runOutputFirstCard(instruction, { graph: 'scene', run: 'unsafe', node: 'hand' }, {
    host: { ...recipeHost, recipeStore: store, recipeDriver: { mode: 'drive', async observe() { calls++; throw new Error('unexpected'); }, async perform() { calls++; } } },
    focus: { current: () => 'unchanged' }, provider: async () => { calls++; throw new Error('unexpected'); },
  });
  if (refused.status !== 'failed' || calls !== 0)
    return simWorldFailure(`Expected non-dry-run refusal without calls; observed ${refused.status}, ${calls} calls`, 'Real input stays closed');
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINDING-REPAIR-TRIO-LAYER-PICKER', title: 'Ordinary card includes recipe evidence',
  async run(ctx) { return checkOrdinaryCards(ctx); },
}];
