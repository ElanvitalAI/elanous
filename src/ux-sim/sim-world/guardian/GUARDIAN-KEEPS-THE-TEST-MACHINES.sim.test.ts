import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GUARDIAN-KEEPS-THE-TEST-MACHINES.js';

for (const seed of [1, 2]) test(`GUARDIAN-KEEPS-THE-TEST-MACHINES seed ${seed}`, async () => {
  const ctx = { seed, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
