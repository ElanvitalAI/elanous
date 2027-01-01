import { expect, test } from 'bun:test';
import { envelopeFromRecipe, listGridRecipes, makeRecipeChunk, readGridRecipe } from './recipes.js';

const EXPECTED_RECIPES = ['authoring', 'facts', 'green', 'implementation', 'research', 'review', 'triage'];
const TRIAGE_ORDER = ['leave out', 'measure', 'land', 'close', 'repair', 'left'] as const;

test('all grid recipes exist, validate, and define pass criteria', () => {
  expect(listGridRecipes()).toEqual(EXPECTED_RECIPES);
  for (const name of EXPECTED_RECIPES) {
    const recipe = readGridRecipe(name);
    expect(recipe.kind).toBe(name);
    expect(recipe.done.length).not.toBe(0);
    for (const d of recipe.done) expect(d.text.trim()).not.toBe('');
  }
});

test('triage recipe preserves the documented PR sorting order', () => {
  const triage = readGridRecipe('triage');
  let cursor = -1;
  for (const step of TRIAGE_ORDER) {
    const next = triage.do.indexOf(step, cursor + 1);
    expect(next, `missing or out-of-order triage step: ${step}`).toBeGreaterThan(cursor);
    cursor = next;
  }
  expect(triage.gives).toBe('data');
  expect(triage.write).toEqual([]);
});

test('envelopeFromRecipe and makeRecipeChunk validate and reject invalid inputs', () => {
  expect(() => readGridRecipe('../etc/passwd')).toThrow('invalid grid recipe name');
  expect(() => readGridRecipe('missing-recipe')).toThrow();
  expect(() => envelopeFromRecipe('triage', { write: ['src/foo.ts'] })).toThrow('words change no file');
  expect(() => makeRecipeChunk({ batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 0, recipe: 'review', items: [{}] })).toThrow('places');
  expect(() => makeRecipeChunk({ batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 1, recipe: 'review', items: [] })).toThrow('at least one item');

  const chunk = makeRecipeChunk({
    batch: 'b1',
    captain: 'cap',
    base: 'a'.repeat(40),
    places: 1,
    recipe: 'review',
    items: [{ target: 'PR #123', do: 'Focus on error handling.' }],
  });
  expect(chunk.envelopes).toHaveLength(1);
  expect(chunk.envelopes[0]!.do).toContain('Target: PR #123');
  expect(chunk.envelopes[0]!.do).toContain('Focus on error handling.');
});
