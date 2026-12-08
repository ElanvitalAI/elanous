import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './design-project-link.js';

test('desktop/design-project-link scenarios exercise exported entry points', async () => {
  expect(simWorldScenarios).toHaveLength(4);
  for (const scenario of simWorldScenarios) {
    const events: unknown[] = [];
    const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device'); }, recorder })).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  }
});
