import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeKey, runWithRecipe } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldScenarios as desktop } from '../desktop/goal-rtcu-recipe-replay-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-RECIPE-REPLAY',
  title: 'Replay a screen recipe twice without model calls and record read failures',
  async run(ctx) {
    // Exercise the full dry-run capability, including covered targets and tail re-planning.
    const proof = await desktop[0]!.run(ctx);
    if (!proof.ok) return proof;
    const rows = createRecipeStore(join(ctx.universeRoot, 'rtcu-recipes'), undefined).reactions().slice(0, 3);
    const actual = rows.map(r => [r.attempt, r.path, r.modelCalls, r.outcome, r.ms]);
    ctx.recorder.event('rtcu.recipe.comparison', { clock: 'synthetic', trials: actual, skydive: 'unmeasured' });
    const expected = [[1, 'model', 1, 'done', 2520], [2, 'recipe', 0, 'done', 120], [3, 'recipe', 0, 'done', 120]];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`Expected three export trials, got ${JSON.stringify(actual)}`);

    // A directory in place of a recipe gives a real read error even under privileged test runners.
    const dir = join(ctx.universeRoot, 'read-error');
    const request = { goal: 'Export the open note as PDF', target_app: 'FixtureApp' };
    mkdirSync(join(dir, recipeKey(request.goal, request.target_app) + '.json'), { recursive: true });
    const store = createRecipeStore(dir, 'fixture-only');
    let touches = 0;
    const unexpected = async (): Promise<never> => { touches++; throw new Error('Unexpected planner or screen access'); };
    const result = await runWithRecipe(request, {
      store, scenario: ctx.scenarioId, now: () => 0, planner: unexpected,
      driver: { mode: 'dry-run', observe: unexpected, perform: unexpected },
    });
    const failures = store.reactions();
    ctx.recorder.event('rtcu.recipe.read', { failures, touches });
    const [row] = failures;
    if (touches !== 0 || result.outcome !== 'failed' || failures.length !== 1 || row?.outcome !== 'failed'
      || row.reason !== 'Recipe read failed' || row.modelCalls !== 0 || row.path !== 'recipe') {
      return simWorldFailure(`Expected one failed read before any action, got ${JSON.stringify(failures)}`);
    }
    return { ok: true };
  },
}];
