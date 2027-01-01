// SIM-WORLD worker · FLEET-GOAL-AUTO-DECOMPOSE — fourteen scenes green over seeds 1..3 · registered in the worker pack as green.
import { describe, expect, test } from 'bun:test';
import { readSimWorldExpectTable } from '../expect-load.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './fleet-decompose.js';

const IDS = ['GOAL-RUBRIC-ATOMIC-MULTI-MODULE', 'DECOMPOSE-BIG-FIVE', 'DECOMPOSE-CYCLE-REPLAN', 'DECOMPOSE-TINY-UNTOUCHED', 'DECOMPOSE-NEEDS-DESIGN', 'DECOMPOSE-INDIVISIBLE', 'DECOMPOSE-BOARD-UNREGISTERED', 'DECOMPOSE-GRAPH-CHILD-PR', 'DECOMPOSE-SUBCELL-FAILS-TWICE',
  'DECOMPOSE-NEW-FILE-GOAL-LAUNCHES', 'DECOMPOSE-SMALL-SKIPS', 'DECOMPOSE-BIG-NEW-FILES-SPLIT', 'DECOMPOSE-BATCH-SIXTEEN', 'DECOMPOSE-REPLAN-WHILE-BETTER'];

function seeded(seed: number): () => number {
  let x = seed * 2654435761 >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

describe('FLEET-GOAL-AUTO-DECOMPOSE sim pack', () => {
  test('the worker pack lists the fourteen scenes · each expected green', () => {
    const worlds = join(import.meta.dir, '../../worlds');
    const rows = ['sim-world-worker.yaml', 'packs/worker/DECOMPOSE-REPLAN-WHILE-BETTER.yaml'].flatMap(file => (parseYaml(readFileSync(join(worlds, file), 'utf8')) as { scenarios: { id: string; module: string }[] }).scenarios);
    expect(rows.filter((s) => s.module === 'src/ux-sim/sim-world/worker/fleet-decompose.ts').map((s) => s.id)).toEqual(IDS);
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(IDS.map(() => 'green'));
    expect(simWorldScenarios.map((s) => s.id).sort()).toEqual([...IDS].sort());
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: all fourteen scenes green`, async () => {
      const results: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        results[scene.id] = await scene.run({
          world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent', random: seeded(seed),
          device: () => { throw new Error('no devices in this pack'); },
        } as never);
      }
      expect(results).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    }, 60_000);
  }
});
