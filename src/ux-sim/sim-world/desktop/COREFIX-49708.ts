import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49708',
  title: 'Driver failures retain the selected layer and failed reaction',
  async run(ctx) {
    const failures: string[] = [];
    for (const phase of ['record', 'replay'] as const) for (const fault of ['perform', 'observe'] as const) {
      const store = createRecipeStore(join(ctx.universeRoot, `${phase}-${fault}`), 'synthetic-key');
      let done = false, fail = false, actions = 0, plans = 0;
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          if (fail && fault === 'observe' && done) throw Error('synthetic observe failure');
          return { app: 'A', title: done ? 'Done' : 'Start', elements: done ? [] : [
            { layer: 'dom', role: 'button', name: 'Go', box: { x: 0, y: 0, w: 10, h: 10 } },
            { layer: 'pixel', role: 'button', name: 'Go', box: { x: 0, y: 0, w: 10, h: 10 } },
          ] };
        },
        async perform() { actions++; if (fail && fault === 'perform') throw Error('synthetic perform failure'); done = true; },
      };
      const deps = { store, driver, planner: async () => { plans++; return { ok: true as const, lines: ['click 5 5'] }; }, now: () => 0, scenario: ctx.scenarioId };
      const request = { goal: 'open', target_app: 'A' };
      if (phase === 'replay') {
        const setup = await runWithRecipe(request, deps);
        if (setup.outcome !== 'done' || !setup.recipeSaved) failures.push(`${phase}-${fault}-setup: expected saved recipe, observed ${setup.outcome}`);
        done = false;
      }
      const before = store.reactions().length, planBefore = plans, actionBefore = actions;
      fail = true;
      let result: Awaited<ReturnType<typeof runWithRecipe>> | undefined;
      let thrown = '';
      try { result = await runWithRecipe(request, deps); } catch (error) { thrown = String(error); }
      const rows = store.reactions();
      const row = rows.at(-1);
      const actual = { outcome: result?.outcome ?? thrown, rows: rows.length - before, phase: row?.layerDecisions?.[0]?.phase,
        layer: row?.layerDecisions?.[0]?.selected, candidates: row?.layerDecisions?.[0]?.candidates, reason: !!row?.layerDecisions?.[0]?.reason,
        rowOutcome: row?.outcome, path: result?.path, plans: plans - planBefore, actions: actions - actionBefore };
      const expected = { outcome: 'failed', rows: 1, phase, layer: 'dom', candidates: ['dom', 'pixel'], reason: true,
        rowOutcome: 'failed', path: phase === 'record' ? 'model' : 'recipe', plans: phase === 'record' ? 1 : 0, actions: 1 };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${phase}-${fault}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      fail = false; done = false;
      const normal = await runWithRecipe(request, deps);
      const last = store.reactions().at(-1);
      if (normal.outcome !== 'done' || last?.outcome !== 'done') failures.push(`${phase}-${fault}-ordinary: expected done and done row, observed ${normal.outcome} and ${last?.outcome}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
