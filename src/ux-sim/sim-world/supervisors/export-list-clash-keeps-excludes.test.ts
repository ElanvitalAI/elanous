import { expect, test } from 'bun:test';
import { simWorldScenarios } from './export-list-clash-keeps-excludes.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';

test('export-list rule and final guard preserve every publication block', async () => {
  const scenario = simWorldScenarios[0]!;
  const events: string[] = [];
  const world = 'supervisors', engine = 'graph', seed = 1, universeRoot = '/unused-export-list-test';
  const recorder = createSimWorldRecorder({ dir: universeRoot, world, scenario: scenario.id, engine, seed });
  const ctx: SimWorldScenarioContext = {
    world, engine, seed, universeRoot, scenarioId: scenario.id,
    recorder: { ...recorder, event: kind => { events.push(kind); } },
    random: () => 0.5, device: () => { throw new Error('Unexpected device'); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
  expect(await scenario.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['export-list-rule-and-edges', 'export-list-main-removal', 'export-list-pr-removal-refused', 'export-list-brain-refused']);
});
