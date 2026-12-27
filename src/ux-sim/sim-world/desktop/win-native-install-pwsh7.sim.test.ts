import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-install-pwsh7.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '',
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    })).toEqual({ ok: true });
  });
}
