import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { runOfficeQaFarm, type OfficeClone } from '../../../office-qa/installer-walk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-REPLANS-TWO-ATTEMPTS',
  title: 'Parallel recipe replans have independently matching attempts',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const goal = 'Install the application and verify completion', app = 'Fixture';
    const dir = join(ctx.universeRoot, 'recipes');
    const store = createRecipeStore(dir, 'sim-key');
    const key = recipeKey(goal, app);
    const saveOld = () => {
      const body = { key, goal, target_app: app, revision: 1,
        steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Old' }, expect: { title: 'Old' } }], done: { title: 'Old' } };
      return store.save({ ...body, id: recipeId(body) });
    };
    check('U1 initial signed recipe', true, saveOld());
    let arrivals = 0, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let plans = 0;
    const clone = (id: string, overlap: boolean): OfficeClone => ({
      handle: id, targetApp: app, stopped: () => false, secureDesktop: async () => false,
      verdict: async () => 'allow', capture: async () => 'captured', feedReady: async () => true,
      wait: async () => {}, emit: async () => {},
      deps: () => ({ store: createRecipeStore(dir, 'sim-key'), scenario: id, now: () => 0,
        planner: async request => {
          if (request.from) plans++;
          if (overlap) { if (++arrivals === 2) release(); await gate; }
          return { ok: true, lines: ['click 5 5'] };
        },
        driver: { mode: 'dry-run', observe: async () => ({ app, title: 'Changed', elements: [
          { layer: 'ax', role: 'button', name: 'New', box: { x: 0, y: 0, w: 10, h: 10 } },
        ] }), perform: async () => {} },
      }),
    });
    // Each farm stops after its first installer result, so only this recipe contributes rows.
    // Make later recipes stop without reaching the planner.
    const make = (id: string, overlap: boolean): OfficeClone => {
      const c = clone(id, overlap); let finished = false;
      return { ...c, stopped: () => finished, emit: async row => { if (row.event === 'result') finished = true; } };
    };
    const results = await runOfficeQaFarm([make('left', true), make('right', true)]);
    const readRepairs = () => existsSync(join(dir, 'recipe-repairs.jsonl')) ? readFileSync(join(dir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    const reactions = store.reactions().filter(row => row.key === key), repairs = readRepairs().filter(row => row.key === key);
    const attempts = repairs.map(row => row.attempt).sort((a, b) => a - b);
    check('C1 concurrent repair attempts', [1, 2], attempts);
    check('C1 reaction match counts', [1, 1], repairs.map(row => reactions.filter(r => r.attempt === row.attempt && r.scenario === row.scenario).length));
    check('U1 farm outcomes', ['done', 'done'], results.map(rows => rows[0]?.reason));
    check('U1 real replan calls', 2, plans);
    check('U1 overlapping planners', 2, arrivals);
    for (const id of ['serial-a', 'serial-b']) {
      check(`E1 ${id} reset`, true, saveOld());
      await runOfficeQaFarm([make(id, false)]);
    }
    check('E1 serial attempts', [1, 2, 3, 4], store.reactions().filter(row => row.key === key).map(row => row.attempt).sort((a, b) => a - b));
    check('E1 serial repair matches', [1, 1], readRepairs().filter(row => ['serial-a', 'serial-b'].includes(row.scenario)).map(row => store.reactions().filter(r => r.key === row.key && r.attempt === row.attempt && r.scenario === row.scenario).length));
    ctx.recorder.event('replans.measured', { attempts, plans, arrivals });
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
