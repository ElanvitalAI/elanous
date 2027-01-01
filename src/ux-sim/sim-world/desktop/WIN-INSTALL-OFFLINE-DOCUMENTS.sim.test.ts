import { expect, test } from 'bun:test';
import { desktopTestContext } from './test-context.js';
import { createSimWorldRecorder } from '../recorder.js';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './WIN-INSTALL-OFFLINE-DOCUMENTS.js';

test('WIN-INSTALL-OFFLINE-DOCUMENTS: an unreachable profile folder never stops the install', async () => {
  const events: Array<[string, unknown]> = [];
  const recorder = { ...createSimWorldRecorder({ dir: '', world: 'desktop', scenario: 'test', engine: 'legacy', seed: 1 }), event(name: string, data: unknown) { events.push([name, data]); } };
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run(desktopTestContext(scenario.id, recorder))).toEqual({ ok: true });
  }
  expect(events[0]).toEqual(['win.install.profile-door', { gated: true, bare: false, answersNull: true }]);
}, 60_000);

test('WIN-INSTALL-OFFLINE-DOCUMENTS: inline product reader context also succeeds', async () => {
  const recorder = createSimWorldRecorder({ dir: '', world: 'desktop', scenario: 'test', engine: 'legacy', seed: 1 });
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder })).toEqual({ ok: true });
  }
}, 60_000);
