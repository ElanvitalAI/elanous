import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

describe('LAND-REPAIR-66018 proof', () => {
  test('scene and green expectation are registered', () => {
    expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'GOAL-LAND-REPAIR-66018-PROOF')).toBe(true);
    expect(readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json')).entries['supervisors/GOAL-LAND-REPAIR-66018-PROOF']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} runs both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'land-repair-66018-'));
      const old = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root;
      try {
        const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-66018-PROOF', engine: 'both', seed, stateRoot: root, runId: `proof-${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.ok).toBe(true);
        expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
          ['legacy', 'pass', 'pass'],
          ['graph', 'pass', 'pass'],
        ]);
      } finally {
        if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = old;
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
