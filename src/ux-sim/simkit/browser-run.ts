import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { browserSceneSchema } from '../../browser-shared/browser-run-scene.js';
import { parseRecipe, recordRecipeStep, type RecipeStep } from '../../decide/recipe.js';
import { createBrowserRecipeProvider } from '../../graph-runner/capability-providers/browser-recipe.js';
import { ledgeredComputerUse } from '../../rtcu/run-cost-ledger.js';
import type { SimWorldScenarioOutcome } from '../sim-world/types.js';

/** Replay only against a scripted site. Each accepted action advances one page
 * state. Missing controls leave the page in place until the screen hand acts. */
export async function replayBrowserScene(path: string, candidate?: string): Promise<SimWorldScenarioOutcome> {
  const scene = JSON.parse(readFileSync(path, 'utf8'));
  if (scene?.schema !== browserSceneSchema || !Array.isArray(scene.plan) || !scene.plan.length ||
      !Array.isArray(scene.expected) || scene.expected.length !== scene.plan.length ||
      !Array.isArray(scene.missing)) throw new Error('Invalid browser scene');
  const expected: RecipeStep[] = scene.expected.map(recordRecipeStep);
  const plan: RecipeStep[] = scene.plan.map(recordRecipeStep);
  const missing = new Set<number>(scene.missing);
  if (missing.size !== scene.missing.length || [...missing].some(i =>
    !Number.isSafeInteger(i) || expected[i]?.layer !== 'screen')) throw new Error('Invalid fallback index');
  const recipe = parseRecipe(candidate ?? JSON.stringify({
    name: 'replay', questions: { ready: { type: 'noul' } }, steps: plan,
  }));
  let index = 0;
  let fallback = false;
  const invoke = ledgeredComputerUse(createBrowserRecipeProvider({
    recipe,
    async click(target) {
      const step = expected[index];
      if (fallback) return 'paused';
      if (step?.layer === 'screen' && missing.has(index) && step.target === target) {
        fallback = true;
        return 'missing';
      }
      if (step?.layer !== 'dom' || step.target['data-el'] !== target) return 'paused';
      index++;
      return 'clicked';
    },
    async screen(target, reason) {
      const step = expected[index];
      if (step?.layer !== 'screen' || step.target !== target || missing.has(index) !== fallback ||
          reason !== (fallback ? 'dom-missing' : 'recipe')) return 'blocked';
      fallback = false;
      index++;
      return 'done';
    },
  }));
  const result = await invoke({ graphId: browserSceneSchema, nodeId: recipe.name, runId: randomUUID(),
    input: { recipe: recipe.name }, outputs: {} });
  return result.outcome === 'done' && index === expected.length && !fallback
    ? { ok: true }
    : { ok: false, diff: `Expected ${expected.length} actions, matched ${index} before ${result.outcome}` };
}
