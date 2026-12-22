import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { temperRecipe, type RecipeRepairRow } from '../../../rtcu/recipe-weave.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A. No process lifecycle changes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COEVO-CHAOS-PRACTICE-YARD-PROOF',
  title: 'Recover three injected screen faults without repeating completed steps',
  async run(ctx) {
    const root = ctx.universeRoot;
    const storeDir = join(root, 'recipes');
    const store = createRecipeStore(storeDir, `scene-${ctx.seed}-${'k'.repeat(32)}`);
    const fixture = join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-screen-action.screen.json');
    const screenRecordings = parseScreenRecordings(readFileSync(fixture, 'utf8'));
    const app = screenRecordings[0]!.targetApp;
    const goal = 'Open display settings';
    const body = {
      key: recipeKey(goal, app), goal, target_app: app, revision: 1,
      steps: ['Display', 'Resolution'].map((name, i) => ({
        verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name },
        expect: { title: i ? 'Display' : 'Settings' },
      })),
      done: { title: 'Resolution' },
    };
    store.save({ id: recipeId(body), ...body });
    const recipe = store.load(body.key);
    if (!recipe) return simWorldFailure('missing recipe', 'Could not load the signed recipe');
    // Pin a generator seed covering all three boundary axes, including a non-entry failure.
    const runId = `yard-${ctx.seed}`;
    const result = await temperRecipe({ root, storeDir, recipe, runId, screenRecordings, count: 3, seed: 27 });
    const rows = readFileSync(result.ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as RecipeRepairRow);
    const expected = [
      ['node-fail', 'stub', 'step-2'],
      ['node-timeout', 'timeout', 'step-1,step-2'],
      ['flaky-boundary', 'fail-first', 'step-1,step-2'],
    ] as const;
    ctx.recorder.event('recipe.chaos-practice', { rows });
    const ids = new Set(rows.flatMap(row => [row.playId, row.recovery?.playId]));
    const ok = result.play.ok && result.play.play.status === 'done' && result.recipeRate === 0
      && rows.length === 3 && ids.size === 6 && expected.every(([axis, fault, tail], i) => {
        const row = rows[i]!;
        const retry = row.recovery;
        return row.runId === runId && row.axis === axis && retry?.fault === fault
          && readPlay(root, row.playId)?.status === 'failed' && retry.recovered && retry.inputs === 0
          && retry.playId !== null && retry.replayed.join(',') === tail && readPlay(root, retry.playId)?.status === 'done';
      });
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(rows), 'Expected three failures and three verified recoveries');
  },
}];
