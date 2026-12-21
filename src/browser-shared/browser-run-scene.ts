import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordRecipeStep, type RecipeStep } from '../decide/recipe.js';

export const browserSceneSchema = 'simkit/browser-run@1';

/** Keep the original plan separate from what the devices actually did. A missing
 * DOM control can turn a planned click into a screen action at the same index. */
export function saveBrowserScene(dir: string, plan: RecipeStep[], evidence?: Readonly<Record<string, unknown>>) {
  try {
    if (!plan.length || !Array.isArray(evidence?.steps) || evidence.steps.length !== plan.length ||
        !Array.isArray(evidence.events)) throw new Error('Incomplete browser run');
    const scene = {
      schema: browserSceneSchema,
      plan: plan.map(recordRecipeStep),
      expected: evidence.steps.map(recordRecipeStep),
      missing: evidence.events.filter(event => event.type === 'dom-missing').map(event => event.index),
    };
    const path = join(dir, `${randomUUID()}.simkit.json`);
    writeFileSync(path, JSON.stringify(scene), { flag: 'wx', mode: 0o600 });
    return { path };
  } catch {
    // The actions already happened. Never turn a write error into a retry of the recipe.
    return { error: 'Could not save the regression scene. Check the run ledger.' };
  }
}
