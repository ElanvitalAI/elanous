/** Explicit execution body only; conflicting declarations are unmeasured, never inferred from runtime/model. */
export function parseLandingBody(...texts: readonly string[]): string | null {
  const values = new Set(texts.flatMap(text => [...text.matchAll(/^Body:[ \t]*([a-z][a-z0-9-]*)[ \t]*\r?$/gmi)].map(m => m[1]!.toLowerCase())));
  const value = values.size === 1 ? [...values][0]! : null;
  return value === 'unidentified' ? null : value;
}
