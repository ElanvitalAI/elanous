import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SIX-WAYS-CREDITS-END-IN-THE-MIDDLE.js';
test('fleet/SIX-WAYS-CREDITS-END-IN-THE-MIDDLE seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const ctx = { world: 'fleet', scenarioId: 'SIX-WAYS-CREDITS-END-IN-THE-MIDDLE', seed, engine: 'fleet', recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  }
});
