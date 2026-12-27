import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-caps.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'win-native-caps-'));
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    try {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder,
        readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
      })).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
