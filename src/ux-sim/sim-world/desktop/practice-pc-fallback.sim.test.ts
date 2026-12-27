import { expect, test } from 'bun:test';
import { simWorldScenarios } from './practice-pc-fallback.js';
import type { SimWorldScenarioContext } from '../types.js';

test('replays both completion routes and rejects incomplete or late evidence', async () => {
  const events: unknown[] = [];
  const recorder = {
    event(_name: string, data: unknown) { events.push(data); },
  } as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(await scenario.run({
    world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); },
    readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
  })).toEqual({ ok: true });
  expect(events).toHaveLength(10);
  expect(events[8]).toMatchObject({ name: 'three-vms', verdict: { outcome: 'fallback-ready', missingVmIds: [] } });
  expect(events[9]).toMatchObject({ name: 'pcs-arrived', verdict: { outcome: 'practice-pcs-arrived' } });
});
