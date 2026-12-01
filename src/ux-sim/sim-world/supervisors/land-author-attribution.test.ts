// SIM-WORLD supervisors test for SUP-LAND-AUTHOR-ATTRIBUTION (seeds 1..5 · both engines legacy + graph).
// Registered via per-supervisor shard files with zero shared hot-file edits.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './land-author-attribution.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SUP-LAND-AUTHOR-ATTRIBUTION sim-world', () => {
  test('scene is discovered via supervisors shard pack and expect table', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-LAND-AUTHOR-ATTRIBUTION']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'SUP-LAND-AUTHOR-ATTRIBUTION')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-LAND-AUTHOR-ATTRIBUTION']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-land-attr-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-LAND-AUTHOR-ATTRIBUTION',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-land-attr-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-LAND-AUTHOR-ATTRIBUTION', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 5-seed both-engine git/gh door sim run on loaded build host
  }
});
