import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './run-doctor-hand-stall.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors · RUN-DOCTOR-HAND-STALL-OWNER', () => {
  test('scene is registered via per-supervisor shard files', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-RUN-DOCTOR-HAND-STALL']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'SUP-RUN-DOCTOR-HAND-STALL')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-RUN-DOCTOR-HAND-STALL']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-rd-hand-stall-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-RUN-DOCTOR-HAND-STALL',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-rd-hand-stall-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-RUN-DOCTOR-HAND-STALL', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000); // 출처: #41657 scene · 2 engines in-process — bun 기본 5초는 부하 호스트에서 6~24초 실측(gcp1 load 110+ · seed 1 = 콜드 import)
  }
});
