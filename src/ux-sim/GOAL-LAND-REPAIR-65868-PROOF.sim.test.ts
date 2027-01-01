import { expect, test } from 'bun:test';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-65868-proof.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('chair closing and budget exhaustion coexist through the real debate runner', async () => {
  const ctx = { world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-65868-PROOF', seed: 1, engine: 'supervisors', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
