import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-edges-1215-cli.js';

test('WIN-NATIVE-EDGES-1215-CLI verifies doctor Node LTS argv and els spawn boundary', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop',
      scenarioId: scenario.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: '',
      random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['win-native-edges.cli']);
});
