/** Shared persisted recipe contract. Payload validation and execution stay with each owner. */
export type RecipeKind = 'web' | 'screen' | 'credential' | 'office' | 'test';
export type RecipeHeader<K extends RecipeKind = RecipeKind> = { schema: 'recipe@1'; kind: K };

/** One guide for every entrance: an old recipe never runs and is never written over. */
export const OLD_RECIPE_GUIDE = 'This recipe was saved in an older format, so it did not run. Move the old file away, then record it again.';
export const isOldRecipe = (value: unknown): boolean =>
  !!value && typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, 'schema');

export function readRecipe<K extends RecipeKind>(value: unknown, kind: K): Record<string, unknown> & RecipeHeader<K> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.hasOwn(value, 'schema') || !Object.hasOwn(value, 'kind')
    || (value as RecipeHeader).schema !== 'recipe@1' || (value as RecipeHeader).kind !== kind) {
    throw new Error(`Expected recipe@1 kind ${kind}. Re-record or explicitly migrate the recipe.`);
  }
  return value as Record<string, unknown> & RecipeHeader<K>;
}
