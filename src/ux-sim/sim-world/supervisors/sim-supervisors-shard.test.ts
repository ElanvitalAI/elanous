// SIM-WORLD supervisors test for SUP-SIM-SUPERVISORS-SHARD (seeds 1..5 · both engines legacy + graph).
// Registered purely via shard files (`worlds/packs/supervisors/sim-supervisors-shard.yaml` & `worlds/expect/supervisors/sim-supervisors-shard.json`)
// with ZERO modifications to the shared `sim-world-supervisors.yaml` or `expect/supervisors.json` hot files.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './sim-supervisors-shard.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SUP-SIM-SUPERVISORS-SHARD sim-world', () => {
  test('scene is discovered purely from per-supervisor shards without editing shared hot files', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-SIM-SUPERVISORS-SHARD']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'SUP-SIM-SUPERVISORS-SHARD')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-SIM-SUPERVISORS-SHARD']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-sup-shard-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-SIM-SUPERVISORS-SHARD',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-sup-shard-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-SIM-SUPERVISORS-SHARD', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});
