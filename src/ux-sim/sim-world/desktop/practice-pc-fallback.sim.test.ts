import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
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
    readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
  })).toEqual({ ok: true });
  expect(events).toHaveLength(10);
  expect(events[8]).toMatchObject({ name: 'three-vms', verdict: { outcome: 'fallback-ready', missingVmIds: [] } });
  expect(events[9]).toMatchObject({ name: 'pcs-arrived', verdict: { outcome: 'practice-pcs-arrived' } });
});
