import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pool-assign-picks-busy-hand.js';

test('POOL-ASSIGN-PICKS-BUSY-HAND retries only before committing assignment', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(scenario.id).toBe('POOL-ASSIGN-PICKS-BUSY-HAND');
  const ctx = { seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await scenario.run(ctx)).toEqual({ ok: true });
});
