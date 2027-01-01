import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('rail landing scene fixture has no blank line at EOF', () => {
  const source = readFileSync(new URL('./rail-landing-scene-fixture.ts', import.meta.url), 'utf8');
  expect(source).toMatch(/\S\n$/);
});

test('rail landing fixture stamps its isolated state root with explicit provenance', () => {
  const source = readFileSync(new URL('./rail-landing-scene-fixture.ts', import.meta.url), 'utf8');
  expect(source).toMatch(/\.\.\.opts\.env,\s*NODE_ENV: opts\.env\?\.NODE_ENV \?\? process\.env\.NODE_ENV,\s*PATH: process\.env\.PATH,\s*ELANOUS_STATE_DIR: dir,\s*ELANOUS_STATE_DIR_SOURCE: 'explicit'/);
});
