import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-INSTALL-OFFLINE-DOCUMENTS.js';

test('WIN-INSTALL-OFFLINE-DOCUMENTS: an unreachable profile folder never stops the install', async () => {
  const events: Array<[string, unknown]> = [];
  const recorder = { event(name: string, data: unknown) { events.push([name, data]); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  }
  expect(events[0]).toEqual(['win.install.profile-door', { gated: true, bare: false, answersNull: true }]);
}, 60_000);
