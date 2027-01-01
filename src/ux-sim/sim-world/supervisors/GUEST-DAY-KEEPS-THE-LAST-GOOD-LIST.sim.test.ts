import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GUEST-DAY-KEEPS-THE-LAST-GOOD-LIST.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) test(`last good list and privacy, seed ${seed}`, async () => {
  const ctx = { seed } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 120_000);
