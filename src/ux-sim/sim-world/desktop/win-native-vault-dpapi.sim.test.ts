import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './win-native-vault-dpapi.js';

test('Windows DPAPI scenes exercise the real file backend', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vault-dpapi-world-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    for (const scenario of simWorldScenarios) {
      const result = await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: join(universeRoot, scenario.id),
        random: () => 0, device: () => { throw new Error('no device'); }, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
      });
      expect(result).toEqual({ ok: true });
    }
    expect(events).toEqual(['vault.dpapi.reopened', 'vault.dpapi.load-failed', 'vault.dpapi.edges',
      'vault.dpapi.recovered', 'vault.dpapi.recovered']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
