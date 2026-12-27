import { expect, test } from 'bun:test';
import { simWorldScenarios } from './clean-mac-release-gate.js';
import type { SimWorldScenarioContext } from '../types.js';

test('only matching synthetic clean-Mac runtime evidence survives release approval', async () => {
  const events: unknown[] = [];
  const recorder = {
    event(name: string, data: unknown) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(await scenario.run({
    world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
  })).toEqual({ ok: true });
  expect(events).toHaveLength(17);
  expect(events.filter(event => (event as { data: { approved: boolean } }).data.approved)).toEqual([
    expect.objectContaining({ data: expect.objectContaining({ name: 'matching clean launch' }) }),
  ]);
});
