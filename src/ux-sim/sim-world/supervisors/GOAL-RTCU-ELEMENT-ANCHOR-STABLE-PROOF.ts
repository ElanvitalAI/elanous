import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type ScreenElement, type ScreenView } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeToWeave, weaveToRecipe } from '../../../rtcu/recipe-weave.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GOAL-RTCU-ELEMENT-ANCHOR-STABLE-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'Three UI variations retain the intended semantic and relative target',
  async run(ctx) {
    const store = createRecipeStore(join(ctx.universeRoot, 'anchors'), 'synthetic-scene-signing-key');
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('rtcu.anchor.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let shift = 0, scale = 1, whitespace = false, reverse = false, edge = '';
    let done = false;
    let clicks: string[] = [];
    const element = (role: string, name: string, y: number): ScreenElement => ({
      layer: 'ax', role, name, box: { x: 100 + shift, y: y * scale + shift, w: 80 * scale, h: 20 * scale },
    });
    const view = (): ScreenView => {
      const target = element('button', whitespace ? '  Save\u00a0 draft  ' : 'Save draft', 160);
      let elements = [element('button', 'Save draft', 20), element('heading', 'Current note', 100), target,
        element('link', 'Save draft', 220)];
      if (edge === 'missing') elements = elements.filter(e => e.role !== 'heading');
      if (edge === 'duplicate-reference') elements.push(element('heading', 'Current note', 300));
      if (edge === 'duplicate-target') elements.push(element('button', 'Save draft', 260));
      if (edge === 'renamed') elements[2] = { ...target, name: 'Delete draft' };
      if (reverse) elements.reverse();
      if (edge === 'covered') elements.push({ ...target, role: 'dialog', name: 'Modal' });
      return { app: 'Fixture Notes', title: done ? 'Saved' : 'Editor', elements };
    };
    const run = () => runWithRecipe({ goal: 'Save the current note', target_app: 'Fixture Notes' }, {
      store, scenario: ID, now: () => 0,
      planner: async ({ from }) => from ? { ok: false, reason: 'Review changed UI' } : { ok: true, lines: ['click 140 170'] },
      driver: { mode: 'dry-run', observe: async () => view(), perform: async line => { clicks.push(line); done = true; } },
    });
    const recorded = await run();
    check('record relative identity', recorded.recipeSaved && !!recorded.recipe?.steps[0]?.target.anchor);
    check('weave preserves anchor', !!recorded.recipe && JSON.stringify(weaveToRecipe(recipeToWeave(recorded.recipe),
      'synthetic-scene-signing-key')) === JSON.stringify(recorded.recipe));
    // Synthetic screen events reach the production runWithRecipe entry; the expected click is pinned independently.
    const variants = [
      { shift: 60, scale: 1, whitespace: false, reverse: false, click: 'click 200 230' },
      { shift: 0, scale: 2, whitespace: false, reverse: true, click: 'click 180 340' },
      { shift: 25, scale: 1, whitespace: true, reverse: true, click: 'click 165 195' },
    ];
    for (const [i, v] of variants.entries()) {
      ({ shift, scale, whitespace, reverse } = v); done = false; clicks = [];
      const result = await run();
      check(`variation ${i + 1}`, result.outcome === 'done' && result.path === 'recipe'
        && result.modelCalls === 0 && JSON.stringify(clicks) === JSON.stringify([v.click]));
    }
    for (edge of ['missing', 'duplicate-reference', 'duplicate-target', 'covered', 'renamed']) {
      done = false; clicks = [];
      const result = await run();
      check(`stop ${edge}`, result.outcome === 'failed' && clicks.length === 0
        && result.repair?.action === 'review-required' && !!result.mismatch);
    }
    // No processes are created: setsid, double-fork, sync-busy, reaper, Windows process lifecycle and inherited-fd are n/a.
    return failures.length ? { ok: false, reason: failures[0]!, diff: failures.join(', ') } : { ok: true };
  },
}];
