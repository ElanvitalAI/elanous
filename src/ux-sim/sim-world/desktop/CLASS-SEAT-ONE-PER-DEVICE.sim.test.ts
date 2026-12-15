import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASS-SEAT-ONE-PER-DEVICE.js';

test('CLASS-SEAT-ONE-PER-DEVICE: one PC = one seat per part · a second PC = a second seat · old seat file moves · old way counts twice', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['seat-device.atelier', 'seat-device.desktop', 'seat-device.second-pc', 'seat-device.migrated', 'seat-device.atelier-first-upgrade', 'seat-device.old-way']);
});
