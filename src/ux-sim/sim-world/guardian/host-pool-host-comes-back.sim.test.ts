import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './host-pool-host-comes-back.js';

for (const seed of [1, 2]) test(`HOST-POOL-HOST-COMES-BACK seed ${seed}`, async () => {
  const ctx = { seed, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30_000);
