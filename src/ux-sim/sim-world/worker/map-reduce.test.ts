// SIM-WORLD worker · MAP-REDUCE@1 — five scenes green over seeds 1..5 · registered in the worker pack with green expectations.
import { describe, expect, test } from 'bun:test';
import { readSimWorldExpectTable } from '../expect-load.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './map-reduce.js';

const IDS = ['MAP-REDUCE-30-SHARDS', 'MAP-REDUCE-HOST-DIES', 'MAP-REDUCE-SHARD-FAILS', 'MAP-REDUCE-DUPLICATE', 'MAP-REDUCE-CANCEL'];

function seeded(seed: number): () => number {
  let x = seed * 2654435761 >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

describe('MAP-REDUCE@1 sim pack', () => {
  test('the worker pack lists the five scenes · each expected green', () => {
    const worlds = join(import.meta.dir, '../../worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module === 'src/ux-sim/sim-world/worker/map-reduce.ts').map((s) => s.id)).toEqual(IDS);
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(['green', 'green', 'green', 'green', 'green']);
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: all five scenes green`, async () => {
      const results: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        results[scene.id] = await scene.run({
          world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent', random: seeded(seed),
          recorder: { event: () => {} }, device: () => { throw new Error('no device needed'); },
        } as never);
      }
      expect(results).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    });
  }
});
