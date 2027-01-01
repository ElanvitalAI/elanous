import { parseRecipe, recipeId, signOf } from './signed-recipe-format.js';
import type { Recipe } from './computer-use-recipe.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import policy from '../../../graphs/policies/computer-use.yaml';

const sensitive = new RegExp(`${policy.screen_ledger.mask_name_re}|${policy.recipe_shoot.sensitive_field_re}`, 'i');

export type RecipeRepairBrain = (prompt: string) => Promise<string>;

async function defaultRepairBrain(prompt: string): Promise<string> {
  const llm = await import('../../llm.js');
  const { getUserConfig } = await import('../../user-config.js');
  const config = getUserConfig();
  const provider = await llm.getProviderForConfigAsync(config, config.llm.model);
  return llm.streamLLM([{ role: 'user', content: prompt }], () => {}, {
    provider,
    preferExplicitProvider: true,
    ...(config.llm.model ? { model: config.llm.model } : {}),
  });
}

/** Re-infer only `failedStep` of a signed DOM recipe from a page snapshot and return a freshly signed r+1 copy. */
export async function repairSignedRecipeStep(
  rawRecipe: unknown,
  failedStep: number,
  snapshot: unknown,
  signingKey: string | undefined,
  invoke: RecipeRepairBrain = defaultRepairBrain,
): Promise<(Recipe & { schema: 'recipe@1'; kind: 'screen' }) | null> {
  const verified = parseRecipe(rawRecipe, signingKey);
  if (!verified || !signingKey || !Number.isSafeInteger(failedStep) || failedStep < 0 || failedStep >= verified.steps.length) {
    return null;
  }
  const targetStep = verified.steps[failedStep]!;
  if (targetStep.verb !== 'click' || targetStep.target.layer !== 'dom') return null;
  const prompt = redactSecretText(
    `A browser recipe step failed because its target was not found. Choose the replacement data-el name from the page snapshot. `
    + `Reply only JSON {"name":"<data-el>"}. Input: ${JSON.stringify({ goal: verified.goal, failedStep, step: targetStep, snapshot })}`,
  );
  let reply: string;
  try {
    reply = await invoke(prompt);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const name = (parsed as { name?: unknown }).name;
  if (typeof name !== 'string' || !/^[\w.:-]+$/.test(name) || sensitive.test(`${targetStep.target.role} ${name}`)) {
    return null;
  }
  const steps = verified.steps.map((step, index) =>
    index === failedStep ? { ...step, target: { ...step.target, name } } : step,
  );
  const body = {
    key: verified.key,
    goal: verified.goal,
    target_app: verified.target_app,
    revision: verified.revision + 1,
    steps,
    done: verified.done,
  };
  const id = recipeId(body);
  const sig = signOf({ id, ...body }, signingKey);
  const repaired = parseRecipe({ schema: 'recipe@1', kind: 'screen', id, ...body, sig }, signingKey);
  return repaired ? { schema: 'recipe@1', kind: 'screen', ...repaired } : null;
}
