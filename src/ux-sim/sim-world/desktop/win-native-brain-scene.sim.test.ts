import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-brain-scene.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'win-native-brain-'));
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    try {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0,
        device: () => { throw new Error('Unexpected external device'); },
        readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
        recorder,
      })).toEqual({ ok: true });
      expect(events).toEqual([scenario.id.endsWith('-EDGES')
        ? 'desktop.native-brain.retry'
        : 'desktop.native-brain.answer']);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 30_000); // Child bun process cold-boots daemon/setup/acp (~4.5-8s on loaded hosts).
}
