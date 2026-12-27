import { expect, test } from 'bun:test';
import { simWorldScenarios } from './land-smart-merge-semantic-guard.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';

test('semantic guard SimKit scene routes the collision and refreshes after author rework', async () => {
  const events: string[] = [];
  const scenario = simWorldScenarios[0]!;
  const world = 'supervisors';
  const engine = 'graph';
  const seed = 1;
  const universeRoot = '/unused-semantic-guard-test';
  const recorder = createSimWorldRecorder({ dir: universeRoot, world, scenario: scenario.id, engine, seed });
  const ctx: SimWorldScenarioContext = {
    world, engine, seed, universeRoot, scenarioId: scenario.id,
    recorder: { ...recorder, event: (kind) => { events.push(kind); } },
    random: () => 0.5,
    device: () => { throw new Error('No device expected'); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
  expect(await scenario.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['concurrent-definitions', 'author-rework', 'author-head-refreshed']);
});
