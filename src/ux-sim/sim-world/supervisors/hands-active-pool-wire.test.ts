import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './hands-active-pool-wire.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors · HANDS-ACTIVE-POOL-WIRE', () => {
  test('scene is registered via per-supervisor shard files', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['HANDS-ACTIVE-POOL-WIRE-ENFORCE']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'HANDS-ACTIVE-POOL-WIRE-ENFORCE')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/HANDS-ACTIVE-POOL-WIRE-ENFORCE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-hands-active-pool-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'HANDS-ACTIVE-POOL-WIRE-ENFORCE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-hands-active-pool-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'HANDS-ACTIVE-POOL-WIRE-ENFORCE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
