// SIM-WORLD worker · REMOTE-CHILD-TEST-UNIVERSE — the seven scenes green over seeds 1..2 (real git ⊕ real bash launcher ⊕ the real
// live port) and the pack registers the seven ids with green expectations. Literal ids (규칙 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readSimWorldExpectTable } from '../expect-load.js';
import { simWorldScenarios } from './remote-test-universe.js';

const IDS = ['RTU-SAME-SHA', 'RTU-SHA-FETCH', 'RTU-DIRTY-PATCH', 'RTU-PROD-WRITE-REFUSED', 'RTU-WORKER-OFFLINE', 'RTU-PROD-PARENT', 'RTU-CACHE-LRU'];

describe('REMOTE-CHILD-TEST-UNIVERSE sim pack', () => {
  test('the worker pack lists the seven scenes · each expected green', () => {
    const worlds = join(import.meta.dir, '../../worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module === 'src/ux-sim/sim-world/worker/remote-test-universe.ts').map((s) => s.id)).toEqual(IDS);
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(['green', 'green', 'green', 'green', 'green', 'green', 'green']);
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });

  for (const seed of [1, 2]) {
    test(`seed ${seed}: all seven scenes green`, async () => {
      const results: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        results[scene.id] = await scene.run({
          world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent', random: () => 0.5,
          recorder: { event: () => {} },
          device: () => { throw new Error('no device needed'); },
        } as never);
      }
      expect(results).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    }, 120_000);
  }
});
