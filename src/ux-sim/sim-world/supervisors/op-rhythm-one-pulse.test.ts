import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './op-rhythm-one-pulse.js';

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

describe('SUP-OP-RHYTHM-ONE-PULSE sim scenario', () => {
  test('worlds/expect/supervisors/op-rhythm-one-pulse.json registers SUP-OP-RHYTHM-ONE-PULSE green', () => {
    const expectPath = resolve(import.meta.dir, '../../worlds/expect/supervisors/op-rhythm-one-pulse.json');
    const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
      entries: Record<string, { expect: string }>;
    };
    expect(table.entries['supervisors/SUP-OP-RHYTHM-ONE-PULSE']?.expect).toBe('green');
  });

  test('runs SUP-OP-RHYTHM-ONE-PULSE across seeds 1-5 x legacy/graph (10/10 PASS)', async () => {
    const scene = simWorldScenarios.find((s) => s.id === 'SUP-OP-RHYTHM-ONE-PULSE');
    expect(scene).toBeDefined();
    const results: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const ctx = {
          world: 'supervisors',
          scenarioId: 'SUP-OP-RHYTHM-ONE-PULSE',
          seed,
          engine,
          universeRoot: '',
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const r = await scene!.run(ctx);
        results.push(`${engine}:${seed}:${r.ok ? 'ok' : `${r.reason}:${r.diff}`}`);
      }
    }
    expect(results).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  }, 60_000);
});
