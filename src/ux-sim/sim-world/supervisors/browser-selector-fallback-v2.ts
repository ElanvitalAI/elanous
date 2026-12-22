import assert from 'node:assert/strict';
import { parseRecipe } from '../../../decide/recipe.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import type { BrowserRecipeHost } from '../../../graph-runner/capability-providers/browser-recipe.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { id: 'GOAL-BROWSER-SELFHEAL-SELECTOR-REPAIR-ROW-V2-PROOF', repair: false, screen: 'done', outcome: 'done' },
  { id: 'BROWSER-SELECTOR-REPAIR-FAILED-SCREEN-RECOVERS', repair: true, screen: 'done', outcome: 'done' },
  { id: 'BROWSER-SELECTOR-REPAIR-AND-SCREEN-BLOCKED', repair: true, screen: 'blocked', outcome: 'needs-human' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id,
  title: `Missing selector: repair ${scene.repair}, screen ${scene.screen}`,
  async run(ctx) {
    const calls: string[] = [];
    const host: BrowserRecipeHost = {
      recipe: parseRecipe(JSON.stringify({ name: 'fallback', questions: { ready: { type: 'noul' } },
        steps: ['first', 'second'].map(target => ({ layer: 'dom', target: { 'data-el': target } })),
      })),
      async click(target) { calls.push(`missing:${target}`); return 'missing'; },
      async screen(target, reason) { calls.push(`screen:${target}:${reason}`); return scene.screen; },
    };
    if (scene.repair) host.selfHeal = async (target, runId, step) => {
      assert.equal(runId, scene.id);
      assert.equal(step, 1);
      calls.push(`repair:${target}`);
      return 'blocked'; // Synthetic inference failure at the real capability entry point.
    };
    const result = await createComputerUseProvider(host)({ graphId: scene.id, nodeId: host.recipe.name,
      runId: scene.id, input: { recipe: 'fallback' }, outputs: {} });
    assert.equal(result.outcome, scene.outcome);
    assert.deepEqual(calls, [
      'missing:first', ...(scene.repair ? ['repair:first'] : []), 'screen:first:dom-missing',
      ...(scene.screen === 'done' ? ['missing:second', 'screen:second:dom-missing'] : []),
    ]);
    ctx.recorder.event('selector.fallback', { outcome: result.outcome, calls });
    return { ok: true };
  },
}));
