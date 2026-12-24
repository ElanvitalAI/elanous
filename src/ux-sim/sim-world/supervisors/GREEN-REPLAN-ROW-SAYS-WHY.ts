import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, runWithRecipe, type RecipePlanner } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GREEN-REPLAN-ROW-SAYS-WHY';
const secret = 'PRIVATE-SCREEN-AND-PLANNER-SECRET';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Replan repair and reaction explain the handoff without private text',
  async run(ctx) {
    const failures: string[] = [];
    const cases = [
      ['C1.planner', 'planner', 'planner-failed'],
      ['C1.alignment', 'alignment', 'plan-does-not-fit'],
      ['C1.screen', 'screen', 'screen-mismatch'],
      ['E1.success', 'success', null],
      ['U1.planner', 'planner', 'planner-failed'],
      ['U1.alignment', 'alignment', 'plan-does-not-fit'],
    ] as const;
    for (const [part, mode, code] of cases) {
      const dir = mkdtempSync(join(ctx.universeRoot, 'repair-why-'));
      try {
        const goal = 'Finish fixture';
        const app = 'Fixture';
        const store = createRecipeStore(dir, 'test-signing-key');
        const body = { key: recipeKey(goal, app), goal, target_app: app, revision: 1,
          steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Old' }, expect: { title: 'Old screen' } }], done: { title: 'Done' } };
        if (!store.save({ ...body, id: recipeId(body) })) throw new Error('fixture recipe was not saved');
        let title = secret, plannerCalls = 0, clicks = 0, sawReplan = false;
        const planner: RecipePlanner = async request => {
          plannerCalls++;
          sawReplan = !!request.from;
          if (mode === 'planner') return { ok: false, reason: secret };
          if (mode === 'alignment') return { ok: true, lines: [] };
          return { ok: true, lines: [mode === 'screen' ? 'click 99 99' : 'click 5 5'] };
        };
        const result = await runWithRecipe({ goal, target_app: app }, { store, planner, now: () => 0, scenario: part,
          driver: { mode: 'dry-run', observe: async () => ({ app, title, elements: [{ layer: 'ax', role: 'button', name: 'New', box: { x: 0, y: 0, w: 10, h: 10 } }] }),
            perform: async () => { clicks++; title = 'Done'; } } });
        const reaction = store.reactions()[0];
        const repairs = readFileSync(join(dir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const repair = repairs[0];
        const observed = { path: result.path, outcome: result.outcome, sawReplan, plannerCalls, clicks, rows: repairs.length,
          action: repair?.action, reactionAction: reaction?.repair?.action,
          ledgerCode: repair?.failureCode ?? null, reactionCode: reaction?.repair?.failureCode ?? null,
          ledgerHasCode: Object.hasOwn(repair, 'failureCode'), reactionHasCode: Object.hasOwn(reaction?.repair ?? {}, 'failureCode'),
          privateText: JSON.stringify(repair).includes(secret) || JSON.stringify(reaction).includes(secret) };
        const expected = { path: 'replan', outcome: mode === 'success' ? 'done' : 'failed', sawReplan: true, plannerCalls: 1,
          clicks: mode === 'success' ? 1 : 0, rows: 1, action: mode === 'success' ? 'replanned' : 'review-required',
          reactionAction: mode === 'success' ? 'replanned' : 'review-required', ledgerCode: code, reactionCode: code,
          ledgerHasCode: code !== null, reactionHasCode: code !== null, privateText: false };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part}: replan rows expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${part}: replan rows expected completed evidence, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    if (failures.length) throw new Error(failures.join('\u2028'));
    ctx.recorder.event('repair-cause', { entrance: 'runWithRecipe', cases: cases.length });
    return { ok: true };
  },
}];
