import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-61723-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('LAND-REPAIR-61723 proof runs the module-relative policy paths', async () => {
  const events: string[] = [];
  const ctx = {
    world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-61723-PROOF', seed: 1, engine: 'legacy', universeRoot: '',
    recorder: { event: (name: string) => events.push(name) },
  } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toContain('land-repair-61723-module-relative-policy');
});
