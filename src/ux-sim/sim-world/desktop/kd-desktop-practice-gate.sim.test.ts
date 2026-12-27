import { expect, test } from 'bun:test';
import { simWorldScenarios } from './kd-desktop-practice-gate.js';
import type { SimWorldScenarioContext } from '../types.js';

test('records three synthetic PC deliveries and four injected failure outcomes', async () => {
  const events: { name: string; data: unknown }[] = [];
  const recorder = {
    event(name: string, data: unknown) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'KD-DESKTOP-PRACTICE-GATE', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); },
    readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
  })).toEqual({ ok: true });
  expect(events[0]).toMatchObject({
    name: 'kd.practice.synthetic-evidence',
    data: { verdict: { runs: [
      { pcId: 'blank-pc-1', status: 'delivered' },
      { pcId: 'blank-pc-2', status: 'delivered' },
      { pcId: 'blank-pc-3', status: 'delivered' },
    ] } },
  });
  expect(events.slice(1).map(event => event.name)).toEqual(Array(4).fill('kd.practice.synthetic-fault'));
});
