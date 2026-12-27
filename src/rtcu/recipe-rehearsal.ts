// Observation: append-only attempt receipts and a terminal summary.
// Judgment: same recipe/head, fresh native run, UIA-confirmed effect, zero model calls.
// Recovery: stop on the first failure; retain evidence and start a new series after repair.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/rtcu-demo-rehearsal.yaml';
import { createMacRecipeReplay, type MacRecipeReplayConfig } from '../graph-runner/capability-providers/computer-use-recipe-mac.js';
import { recipeKey, runWithRecipe, type RecipeRunDeps, type ReactionRow } from '../graph-runner/capability-providers/computer-use-recipe.js';

export interface RecipeRehearsalInput {
  request: Parameters<typeof runWithRecipe>[0];
  deps: RecipeRunDeps;
  mac?: Omit<MacRecipeReplayConfig, 'runId'>;
  root: string;
  head: string;
  universe: 'test' | 'real';
  /** Restore the starting screen before EVERY attempt; rejection stops the series. */
  prepare(attempt: number): Promise<void>;
}

export async function rehearseRecipe(input: RecipeRehearsalInput) {
  const { request, deps } = input;
  const hasMac = Boolean(input.mac ?? deps.mac);
  if (!/^[a-f0-9]{40}$/.test(input.head) || !['test', 'real'].includes(input.universe)
    || deps.driver.mode !== 'drive' || !deps.windows === !hasMac) throw Error('Native replay (Windows or Mac, one) and a commit are required');
  const api = (input.mac ?? deps.mac ?? deps.windows)!;
  const key = recipeKey(request.goal, request.target_app);
  const recipe = deps.store.load(key);
  if (!recipe) throw Error('A saved recipe is required');
  const required = Math.max(3, Math.min(10, Math.trunc(Number(policy.consecutive)) || 3));
  const seriesId = randomUUID();
  const dir = join(input.root, seriesId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const attempts: { runId: string; status: 'pass' | 'fail'; reason: string; reaction?: ReactionRow }[] = [];
  const summary = (status: 'running' | 'pass' | 'fail') => ({
    seriesId, scene: 5, head: input.head, recipeId: recipe.id, universe: input.universe,
    required, status, attempts,
  });
  const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  save('started.json', summary('running'));
  for (let attempt = 1; attempt <= required; attempt++) {
    const runId = seriesId + '-' + attempt;
    let status: 'pass' | 'fail' = 'fail', reason = 'Preparation or native replay failed';
    let reaction: ReactionRow | undefined;
    try {
      if (api.signal.aborted) throw Error('Aborted');
      await input.prepare(attempt);
      if (deps.store.load(key)?.id !== recipe.id) throw Error('Recipe changed');
      const before = deps.store.reactions().length;
      const runDeps = input.mac
        ? { ...deps, mac: createMacRecipeReplay({ ...input.mac, runId }) }
        : deps.mac
          ? { ...deps, mac: { ...deps.mac, runId } }
          : { ...deps, windows: { ...deps.windows!, runId } };
      const result = await runWithRecipe(request, runDeps);
      const added = deps.store.reactions().slice(before);
      reaction = added[0];
      if (result.outcome === 'done' && result.path === 'recipe' && result.modelCalls === 0
        && added.length === 1 && reaction?.runId === runId && reaction.key === key
        && reaction.outcome === 'done' && reaction.path === 'recipe' && reaction.modelCalls === 0
        && reaction.method && deps.store.load(key)?.id === recipe.id) {
        status = 'pass'; reason = deps.mac ? 'Shortcuts replay confirmed by the screen postcondition' : 'Native API replay confirmed by UIA';
      } else reason = 'Replay did not produce one matching successful native receipt';
    } catch { /* Fail closed; raw exception text can contain device secrets. */ }
    const receipt = { runId, status, reason, ...(reaction && { reaction }) };
    attempts.push(receipt);
    save(`attempt-${attempt}.json`, receipt);
    if (status !== 'pass') break;
  }
  const result = summary(attempts.length === required && attempts.every(r => r.status === 'pass') ? 'pass' : 'fail');
  save('summary.json', result);
  return result;
}
