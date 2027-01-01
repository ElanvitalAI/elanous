import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './A-ROLE-IS-NOT-LOST-BY-ONE-READING.js';

for (const seed of [1, 2]) test(`A-ROLE-IS-NOT-LOST-BY-ONE-READING seed ${seed}`, async () => {
  const ctx = { seed, scenarioId: simWorldScenarios[0]!.id, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30_000);
