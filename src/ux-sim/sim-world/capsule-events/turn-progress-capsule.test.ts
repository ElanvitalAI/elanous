// SIM-WORLD capsule-events test for TURN-PROGRESS-CAPSULE (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './turn-progress-capsule.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('TURN-PROGRESS-CAPSULE sim-world', () => {
  test('scene is registered in capsule-events pack and expect table', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['TURN-PROGRESS-CAPSULE']);
    const pack = loadSimWorldPack('capsule-events', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'TURN-PROGRESS-CAPSULE')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['capsule-events/TURN-PROGRESS-CAPSULE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-tpc-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'capsule-events',
          only: 'TURN-PROGRESS-CAPSULE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-tpc-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'TURN-PROGRESS-CAPSULE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 5-seed both-engine capsule-events sim run on loaded build host
  }
});
