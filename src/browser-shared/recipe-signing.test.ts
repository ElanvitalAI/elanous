import { expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { signRecipeBody, verifyRecipeBody } from './recipe-signing.js';

test('shared signer preserves the existing browser recipe@1 envelope bytes', () => {
  const body = { schema: 'recipe@1' as const, kind: 'web' as const, name: 'fixture', revision: 1, steps: [] };
  const key = 'synthetic-key';
  const previous = createHmac('sha256', key).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex');
  expect(signRecipeBody(body, key)).toBe(previous);
  expect(verifyRecipeBody(body, previous, key)).toBe(true);
  expect(verifyRecipeBody(body, previous)).toBe(false);
});
