import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ONE-PAGE-RESULT-WITHOUT-GOAL-CARD.js';

test('one result and larger orders follow their real draft routes', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', readProduct: () => '', random: () => 0,
    device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  expect(events).toHaveLength(6);
});
