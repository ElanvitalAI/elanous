import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type ScreenElement, type ScreenView } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { SimWorldScenario } from '../types.js';

const element = (role: string, name: string, y: number): ScreenElement => ({
  layer: 'ax', role, name, box: { x: 100, y, w: 80, h: 20 },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49804', title: 'Invalid geometry and landmarks fail safely through recipe recording and replay',
  async run(ctx) {
    const failures: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      try {
        const store = createRecipeStore(join(ctx.universeRoot, `anchor-${part}`), 'synthetic-scene-signing-key');
        let state = 'record', done = false;
        let clicks: string[] = [];
        const view = (): ScreenView => {
          const selected = element('button', 'Save draft', 160);
          const other = element('button', 'Save draft', state === 'invalid' ? 220 : 20);
          const target = state === 'invalid' ? { ...selected, box: { ...selected.box, w: 0 } } : selected;
          return { app: 'Fixture Notes', title: done ? 'Saved' : 'Editor', elements: [other, element('heading', 'Current note', 100), target] };
        };
        const run = () => runWithRecipe({ goal: 'Save the current note', target_app: 'Fixture Notes' }, {
          store, scenario: `geometry-${part}`, now: () => 0,
          planner: async ({ from }) => from ? { ok: false, reason: 'Review changed UI' } : { ok: true, lines: ['click 140 170'] },
          driver: { mode: 'dry-run', observe: async () => view(), perform: async line => { clicks.push(line); done = true; } },
        });
        const recorded = await run();
        done = false; clicks = []; state = 'normal';
        const ordinary = await run();
        const ordinaryClicks = [...clicks];
        done = false; clicks = []; state = 'invalid';
        const invalid = await run();
        const observed = { recorded: recorded.recipeSaved, anchor: !!recorded.recipe?.steps[0]?.target.anchor,
          ordinary: ordinary.outcome, path: ordinary.path, ordinaryClicks, invalid: invalid.outcome, invalidClicks: clicks };
        const expected = { recorded: true, anchor: true, ordinary: 'done', path: 'recipe', ordinaryClicks: ['click 140 170'], invalid: 'failed', invalidClicks: [] };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part} geometry: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) { failures.push(`${part} geometry: expected recorded and safely replayed recipe, observed ${String(error)}`); }
      for (const [name, role, label] of [['multiline', 'heading', 'Current\nnote'], ['empty-role', '', 'Current note'], ['ordinary', 'heading', 'Current note']] as const) {
        try {
          const store = createRecipeStore(join(ctx.universeRoot, `landmark-${part}-${name}`), 'synthetic-scene-signing-key');
          let done = false;
          const view = (): ScreenView => ({ app: 'Fixture Notes', title: done ? 'Saved' : 'Editor', elements: [
            element('button', 'Save draft', 20), element(role, label, 100), element('button', 'Save draft', 160),
          ] });
          const result = await runWithRecipe({ goal: 'Save the current note', target_app: 'Fixture Notes' }, {
            store, scenario: `landmark-${part}-${name}`, now: () => 0,
            planner: async () => ({ ok: true, lines: ['click 140 170'] }),
            driver: { mode: 'dry-run', observe: async () => view(), perform: async () => { done = true; } },
          });
          const observed = { outcome: result.outcome, saved: result.recipeSaved, anchor: !!result.recipe?.steps[0]?.target.anchor };
          const expected = { outcome: 'done', saved: true, anchor: name === 'ordinary' };
          if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)} (reason ${result.reason})`);
        } catch (error) { failures.push(`${part} ${name}: expected saved and reloaded recipe, observed ${String(error)}`); }
      }
    }
    if (failures.length) throw new Error(failures.join('\u2028'));
    return { ok: true };
  },
}];
