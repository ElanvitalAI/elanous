import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-DESKTOP-UPDATE-PUSH-HINT-A2-PROOF.js';

test('desktop update → one popup including skipped versions, literal text, offline cache and silent retry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const result = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot: '', random: () => 0, device: () => { throw new Error('no device'); }, recorder });
    expect(result).toEqual({ ok: true });
  }
  expect(events).toEqual(['notes.summary', 'notes.single', 'notes.skipped', 'notes.cache', 'notes.missing', 'notes.retry', 'notes.retry']);
});
