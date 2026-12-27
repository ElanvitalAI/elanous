import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASS-CODE-CLEANUP-RETRY-IDEMPOTENT.js';

for (const seed of [1, 2, 3]) {
  test(`CLASS-CODE-CLEANUP-RETRY-IDEMPOTENT · seed ${seed}`, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot: '', random: () => 0,
        device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
      expect(res).toEqual({ ok: true });
    }
    expect(events).toEqual(['class-code.undo-retry', 'class-code.undo-retry']);
  });
}
