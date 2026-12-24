import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey, runWithRecipe } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-REPLAN-ATTEMPTS-ARE-UNIQUE',
  title: 'Concurrent replans keep distinct reaction and repair attempts',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'replan-attempts');
    const store = createRecipeStore(dir, 'scene-key');
    const key = recipeKey('g', 'A');
    const body = { key, goal: 'g', target_app: 'A', revision: 1,
      steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Old' }, expect: { title: 'Old' } }], done: { title: 'Old' } };
    if (!store.save({ ...body, id: recipeId(body) })) return simWorldFailure('U1: expected a saved recipe, observed no saved recipe');
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>(resolve => { release = resolve; });
    const run = (scenario: string, wait: boolean) => runWithRecipe({ goal: 'g', target_app: 'A' }, {
      store: createRecipeStore(dir, 'scene-key'), scenario, now: () => 0,
      driver: { mode: 'dry-run', async observe() { return { app: 'A', title: 'Changed', elements: [] }; }, async perform() {} },
      planner: async ({ from }) => { if (wait && ++arrived === 2) release(); if (wait) await both;
        return { ok: false, reason: from ? 'synthetic replan refused' : 'unexpected initial plan' }; },
    });
    const results = await Promise.all([run('concurrent-a', true), run('concurrent-b', true)]);
    const later = [await run('sequential-a', false), await run('sequential-b', false)];
    const reactions = store.reactions();
    const repairs = readFileSync(join(dir, 'recipe-repairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const attempts = (prefix: string) => reactions.filter(row => row.scenario.startsWith(prefix)).map(row => row.attempt).sort((a, b) => a - b);
    const concurrent = attempts('concurrent-'), sequential = attempts('sequential-');
    const match = repairs.length === 4 && repairs.every(row => reactions.filter(r => r.key === row.key && r.attempt === row.attempt && r.repair && r.scenario === row.scenario && reactions.filter(other => other.key === row.key && other.attempt === row.attempt).length === 1).length === 1);
    const failures: string[] = [];
    if (JSON.stringify(concurrent) !== '[1,2]' || !match) failures.push(`C1: expected concurrent attempts [1,2] and one matching reaction per repair, observed attempts ${JSON.stringify(concurrent)} and matching=${match}`);
    if (JSON.stringify(sequential) !== '[3,4]') failures.push(`E1: expected sequential attempts [3,4], observed ${JSON.stringify(sequential)}`);
    if (arrived !== 2 || JSON.stringify(concurrent) !== '[1,2]' || !match || [...results, ...later].some(r => r.path !== 'replan' || r.reason !== 'synthetic replan refused')) failures.push(`U1: expected two simultaneous real replans and two later replans, observed arrivals=${arrived} attempts=${JSON.stringify(concurrent)} matching=${match} results=${JSON.stringify([...results, ...later].map(r => [r.path, r.reason]))}`);
    ctx.recorder.event('replan.attempts', { reactions, repairs });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
