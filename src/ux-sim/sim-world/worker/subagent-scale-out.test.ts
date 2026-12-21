// SIM-WORLD worker · SUBAGENT-SCALE-OUT — every scene green over seeds 1..5 (each seed = a different completion order) and the
// pack registers the seven ids with green expectations. Literal ids and reasons (규칙 11).
import { describe, expect, test } from 'bun:test';
import { readSimWorldExpectTable } from '../expect-load.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from './subagent-scale-out.js';

const IDS = ['SUBAGENT-FANOUT-30', 'SUBAGENT-HOST-OFFLINE', 'SUBAGENT-CHILD-CRASH', 'SUBAGENT-TURN-ENDED', 'SUBAGENT-NESTED', 'SUBAGENT-NO-COUNT-CAP', 'SUBAGENT-DUPLICATE'];

function seeded(seed: number): () => number {
  let x = seed * 2654435761 >>> 0;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

describe('SUBAGENT-SCALE-OUT sim pack', () => {
  test('the worker pack lists the seven scenes · each expected green', () => {
    const worlds = join(import.meta.dir, '../../worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module === 'src/ux-sim/sim-world/worker/subagent-scale-out.ts').map((s) => s.id)).toEqual(IDS);
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(['green', 'green', 'green', 'green', 'green', 'green', 'green']);
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: all seven scenes green`, async () => {
      const results: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        const events: string[] = [];
        results[scene.id] = await scene.run({
          world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent', random: seeded(seed),
          recorder: { event: (name: string) => { events.push(name); } },
          device: () => { throw new Error('no device needed'); },
        } as never);
      }
      expect(results).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    });
  }
});
