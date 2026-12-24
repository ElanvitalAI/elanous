import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, runWithRecipe, type RecipePlanner } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-PLANNER-THROW-LEAVES-A-ROW',
  title: 'Planner exceptions leave a review handoff after a replay mismatch',
  async run(ctx) {
    const failures: string[] = [];
    for (const [part, mode] of [['C1.throw', 'throw'], ['C1.reject', 'reject'], ['E1.answer', 'answer'], ['E1.failed-answer', 'failed-answer'], ['U1.provider', 'reject']] as const) {
      try {
        const dir = join(ctx.universeRoot, `planner-${ctx.seed}-${part}`);
        const store = createRecipeStore(dir, 'fixture-signing-key');
        const goal = 'Complete setup', app = 'Fixture';
        const body = { key: recipeKey(goal, app), goal, target_app: app, revision: 1,
          steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Old' }, expect: { title: 'Old screen' } }], done: { title: 'Done' } };
        if (!store.save({ ...body, id: recipeId(body) })) throw new Error('fixture recipe not saved');
        let title = 'New screen', calls = 0, clicks = 0;
        const planner: RecipePlanner = () => {
          calls++;
          if (mode === 'throw') throw new Error('provider unavailable');
          if (mode === 'reject') return Promise.reject(new Error('provider unavailable'));
          if (mode === 'failed-answer') return Promise.resolve({ ok: false, reason: 'provider declined' });
          return Promise.resolve({ ok: true, lines: ['click 5 5'] });
        };
        let outcome = 'escaped';
        try {
          const result = await runWithRecipe({ goal, target_app: app }, { store, planner, scenario: part, now: () => 0,
            driver: { mode: 'dry-run', observe: async () => ({ app, title, elements: [{ layer: 'ax', role: 'button', name: 'New', box: { x: 0, y: 0, w: 10, h: 10 } }] }),
              perform: async () => { clicks++; title = 'Done'; } } });
          outcome = result.outcome;
        } catch { /* Record missing rows rather than aborting the remaining cases. */ }
        const reactions = store.reactions();
        const file = join(dir, 'recipe-repairs.jsonl');
        const repairs = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
        const observed = { outcome, calls, clicks, reactions: reactions.length, repairs: repairs.length,
          reactionOutcome: reactions[0]?.outcome ?? null, reactionPath: reactions[0]?.path ?? null,
          reactionAction: reactions[0]?.repair?.action ?? null, repairAction: repairs[0]?.action ?? null,
          reactionCode: reactions[0]?.repair?.failureCode ?? null, repairCode: repairs[0]?.failureCode ?? null };
        const success = mode === 'answer';
        const expected = { outcome: success ? 'done' : 'failed', calls: 1, clicks: success ? 1 : 0, reactions: 1, repairs: 1,
          reactionOutcome: success ? 'done' : 'failed', reactionPath: 'replan',
          reactionAction: success ? 'replanned' : 'review-required', repairAction: success ? 'replanned' : 'review-required',
          reactionCode: success ? null : 'planner-failed', repairCode: success ? null : 'planner-failed' };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part}: planner ${mode} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${part}: expected completed evidence, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
      }
    }
    if (failures.length) throw new Error(failures.join('\u2028'));
    ctx.recorder.event('planner-handoff', { entrance: 'runWithRecipe', cases: 5 });
    return { ok: true };
  },
}];
