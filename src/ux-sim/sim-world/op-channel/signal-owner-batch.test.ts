// OP-SIGNAL-OWNER-BATCH sim scene under bun test (seeds 1-5 x legacy/graph both engines) —
// the pack row in sim-world-op-channel.yaml runs the same module through `eln sim world run op-channel`.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './signal-owner-batch.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the op-signal-owner-batch scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['OP-SIGNAL-OWNER-BATCH']);
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`OP-SIGNAL-OWNER-BATCH · seed ${seed} × legacy/graph green with replay equality`, async () => {
    const evs: Record<string, unknown[]> = { legacy: [], graph: [] };
    for (const engine of ['legacy', 'graph'] as const) {
      const ctx = {
        world: 'op-channel',
        scenarioId: 'OP-SIGNAL-OWNER-BATCH',
        seed,
        engine,
        universeRoot: '/nonexistent',
        recorder: { event: (k: string, d: unknown) => { evs[engine]!.push({ k, d }); } },
        random: seeded(seed),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const outcome = await simWorldScenarios[0]!.run(ctx);
      expect(outcome).toEqual({ ok: true });
    }
    expect(evs.graph).toEqual(evs.legacy);
  });
}

test('OP-SIGNAL-OWNER-BATCH is registered green in the real world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['op-channel/OP-SIGNAL-OWNER-BATCH']?.expect).toBe('green');
});
