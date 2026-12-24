import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, type RecipePlanner } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { runOfficeQaFarm, type OfficeClone } from '../../../office-qa/installer-walk.js';
import type { SimWorldScenario } from '../types.js';

const goal = 'Install the application and verify completion';
const app = 'Fixture';
const secret = 'PRIVATE-ERROR-AND-SCREEN';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-ROW-SAYS-THE-CAUSE',
  title: 'Repair and reaction identify the replan handoff without private text',
  async run(ctx) {
    const failures: string[] = [];
    for (const [part, mode, code] of [
      ['C1.planner', 'planner', 'planner-failed'],
      ['C1.alignment', 'alignment', 'plan-does-not-fit'],
      ['C1.screen', 'screen', 'screen-mismatch'],
      ['E1.success', 'success', null],
      ['U1.planner', 'planner', 'planner-failed'],
    ] as const) {
      try {
        const dir = join(ctx.universeRoot, `${part}-${ctx.seed}`);
        const store = createRecipeStore(dir, 'test-signing-key');
        const target = { layer: 'ax' as const, role: 'button', name: 'Old' };
        const body = { key: recipeKey(goal, app), goal, target_app: app, revision: 1,
          steps: [{ verb: 'click' as const, target, expect: { title: 'Old screen' } }], done: { title: 'Done' } };
        if (!store.save({ ...body, id: recipeId(body) })) throw Error('fixture recipe was not saved');
        let title = secret, stopped = false, plannerCalls = 0, clicks = 0;
        const planner: RecipePlanner = async () => {
          plannerCalls++;
          if (mode === 'planner') return { ok: false, reason: secret };
          if (mode === 'alignment') return { ok: true, lines: [] };
          return { ok: true, lines: [mode === 'screen' ? 'click 99 99' : 'click 5 5'] };
        };
        const clone: OfficeClone = {
          handle: part, targetApp: app, stopped: () => stopped, secureDesktop: async () => false,
          verdict: async () => 'allow', capture: async () => 'capture', feedReady: async () => true,
          wait: async () => {}, emit: async row => { if (row.event === 'result') stopped = true; },
          deps: () => ({ store, planner, now: () => 0, scenario: part, driver: {
            mode: 'dry-run', observe: async () => ({ app, title, elements: [{ layer: 'ax', role: 'button', name: 'New', box: { x: 0, y: 0, w: 10, h: 10 } }] }),
            perform: async () => { clicks++; title = 'Done'; },
          } }),
        };
        const rows = await runOfficeQaFarm([clone]);
        const reaction = store.reactions()[0];
        const repairs = readFileSync(join(dir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const repair = repairs[0];
        const observed = { entrance: rows[0]?.[0]?.recipe, outcome: rows[0]?.[0]?.reason, plannerCalls, clicks,
          action: repair?.action, ledgerCode: repair?.failureCode ?? null, reactionCode: reaction?.repair?.failureCode ?? null,
          ledgerHasCode: Object.hasOwn(repair, 'failureCode'), reactionHasCode: Object.hasOwn(reaction?.repair ?? {}, 'failureCode'),
          privateText: JSON.stringify(repair).includes(secret) || JSON.stringify(reaction).includes(secret) };
        const expected = { entrance: 'installer', outcome: mode === 'success' ? 'done' : 'failed', plannerCalls: 1,
          clicks: mode === 'success' ? 1 : 0, action: mode === 'success' ? 'replanned' : 'review-required',
          ledgerCode: code, reactionCode: code, ledgerHasCode: code !== null, reactionHasCode: code !== null, privateText: false };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      } catch (error) {
        failures.push(`${part}: expected completed evidence, observed ${JSON.stringify(error instanceof Error ? error.message : String(error))}`);
      }
    }
    if (failures.length) throw new Error(failures.join('\u2028'));
    ctx.recorder.event('repair-cause', { entrance: 'runOfficeQaFarm', cases: 5 });
    return { ok: true };
  },
}];
