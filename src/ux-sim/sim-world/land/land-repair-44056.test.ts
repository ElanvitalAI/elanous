import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-repair-44056.js';

for (const seed of [1, 2, 3]) {
  test(`LAND-REPAIR-44056 routes every hq captain brain door to its catalog provider seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-'));
    try {
      const events: { kind: string; data: unknown }[] = [];
      const ctx = { world: 'land', scenarioId: 'LAND-REPAIR-44056', seed, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result).toEqual({ ok: true });
      expect(events[0]).toEqual({ kind: 'captain.brain-door', data: { routes: ['claude-acp', 'terra-default', 'captain.agy-apex', 'grok'], providers: ['claude', 'openai-codex', 'agy', 'grok'] } });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 120_000); // graphs/policies/sim-at-land.yaml
}
