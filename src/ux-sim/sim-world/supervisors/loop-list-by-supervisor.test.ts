// LOOP-LIST-BY-SUPERVISOR sim scene under bun test (seeds 1-5 x legacy and graph engines).
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './loop-list-by-supervisor.js';

test('the supervisor list scene list is literal', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['SUP-LOOP-LIST-TREE']);
});

test('SUP-LOOP-LIST-TREE · seeds 1-5 x legacy/graph green', async () => {
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const ctx = {
        world: 'supervisors',
        scenarioId: 'SUP-LOOP-LIST-TREE',
        seed,
        engine,
        universeRoot: '/nonexistent',
        recorder: { event: () => {} },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const r = await simWorldScenarios[0]!.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${e}:${s}:ok`)));
});

test('SUP-LOOP-LIST-TREE is registered green in the real world baseline', () => {
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/SUP-LOOP-LIST-TREE']?.expect).toBe('green');
});
