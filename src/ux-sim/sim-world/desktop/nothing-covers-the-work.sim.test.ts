import { expect, test } from 'bun:test';
import { simWorldScenarios } from './nothing-covers-the-work';
import type { SimWorldScenarioContext } from '../types';

for (const seed of [1, 2]) test(`terminal controls, seed ${seed}`, async () => {
  const ctx = { seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0].run(ctx)).toEqual({ ok: true });
});
