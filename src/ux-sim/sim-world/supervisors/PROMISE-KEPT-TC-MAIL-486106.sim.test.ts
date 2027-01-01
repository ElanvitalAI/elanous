import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

describe('PROMISE-KEPT-TC-MAIL-486106', () => {
  test('registers through the shipped world pack loader', () => {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'PROMISE-KEPT-TC-MAIL-486106')).toBe(true);
  });

  for (const seed of [1, 2, 3]) {
    test(`runs through the shipped world entry on seed ${seed}`, async () => {
      const root = mkdtempSync(join(tmpdir(), `promise-kept-486106-${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'PROMISE-KEPT-TC-MAIL-486106',
          stateRoot: root,
          runId: `promise-kept-486106-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
        expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
          ['legacy', 'green', 'pass', 'pass'],
          ['graph', 'green', 'pass', 'pass'],
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
  }
});
