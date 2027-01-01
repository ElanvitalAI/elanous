import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './LAND-REPAIR-56167-SEEN.js';

test('LAND-REPAIR-56167-SEEN', async () => {
  const scenario = simWorldScenarios[0]!;
  const recorder = createSimWorldRecorder({ dir: tmpdir(), world: 'desktop', scenario: scenario.id, engine: 'legacy', seed: 1 });
  expect(await scenario.run({ seed: 1, scenarioId: scenario.id, world: 'desktop', engine: 'legacy', universeRoot: tmpdir(),
    random: () => 0.5, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder })).toEqual({ ok: true });
}, 30000);
