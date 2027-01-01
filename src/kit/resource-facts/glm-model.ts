// The big GLM: which model the subscription route `glm` and the credit route `or-glm` run today. A new GLM is one edit in
// graphs/policies/llm/catalog.yaml (its row, with the routes moved to it); no other file names the default.
import { catalogFamilyIfReadable, type CatalogModel } from './llm-catalog.js';

const models = catalogFamilyIfReadable('glm').filter((m) => m.status !== 'retired');
const orId = (modelId: string): string => `openrouter/${modelId}`;
const unique = (ids: readonly string[]): readonly string[] => [...new Set(ids)];
// Without a readable catalog (one log line there) the program still starts; the family name stands in, which a server refuses by name.
const routeId = (name: string): string => models.flatMap((m) => m.routes).find((r) => r.name === name)?.modelId ?? 'glm';

/** The id on the Z.ai Coding Plan. */
export const GLM_MODEL = routeId('glm');
/** The same model through OpenRouter, with the `openrouter/` prefix our model ids carry. */
export const GLM_OPENROUTER_MODEL = orId(routeId('or-glm'));

const planRow = (m: CatalogModel): boolean => m.routes.some((r) => r.provider === 'glm' && r.billing === 'subscription');
const planIds = models.filter(planRow).sort((a, b) => Number(a.status === 'reserve') - Number(b.status === 'reserve')).map((m) => m.id);
/** Every GLM the Coding Plan answers to: the default first, the ones kept only for whoever names them last. */
export const GLM_PLAN_MODELS = unique([GLM_MODEL, ...planIds]);
/** The big GLMs on OpenRouter, the default first: a money rule that names one of them holds for all. */
export const GLM_OPENROUTER_MODELS = unique([GLM_OPENROUTER_MODEL, ...models.filter((m) => !m.id.includes('flash'))
  .flatMap((m) => m.routes).filter((r) => r.provider === 'openrouter').map((r) => orId(r.modelId))]);

/** Coding Plan credits per 10,000 tokens. A model without a written rate counts as the dearest one, never as free. */
export function glmPlanCredits(model: string): { input: number; cached: number; output: number } {
  const rated = models.flatMap((m) => (m.planCredits ? [{ id: m.id, ...m.planCredits }] : []));
  const top = (k: 'input' | 'cached' | 'output'): number => Math.max(...rated.map((r) => r[k]), Number.MIN_VALUE);
  return rated.find((r) => r.id === model) ?? { input: top('input'), cached: top('cached'), output: top('output') };
}

const row = models.find((m) => m.id === GLM_MODEL);
export const GLM_LABEL = row?.label.replace('-', ' ') ?? 'GLM';
export const GLM_PRICE_WORDS = row?.price ? `$${row.price.input}/$${row.price.output} per MTok` : 'price not known';

/** The OpenRouter id of a big GLM however it is written (`glm-N` · `z-ai/glm-N` · `openrouter/z-ai/glm-N`); undefined = not one of them. */
export function glmOpenRouterId(model: string): string | undefined {
  const id = orId(`z-ai/${model.trim().toLowerCase().replace(/^openrouter\//, '').replace(/^z-ai\//, '')}`);
  return GLM_OPENROUTER_MODELS.includes(id) ? id : undefined;
}
