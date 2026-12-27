import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-REPAIR-56121-SEEN.js';

test('desktop/LAND-REPAIR-56121-SEEN verifies offline commands and queued message delivery', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({
    world: 'desktop',
    scenarioId: 'LAND-REPAIR-56121-SEEN',
    engine: 'legacy',
    seed: 1,
    universeRoot: '',
    random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); },
    recorder,
  });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['land-repair.56121.seen']);
});
