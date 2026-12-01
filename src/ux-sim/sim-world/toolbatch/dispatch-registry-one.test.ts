// SIM-WORLD toolbatch test for DISPATCH-REGISTRY-ONE (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './dispatch-registry-one.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('DISPATCH-REGISTRY-ONE sim-world', () => {
  test('scene is registered in toolbatch pack and expect table', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['DISPATCH-REGISTRY-ONE']);
    const pack = loadSimWorldPack('toolbatch', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'DISPATCH-REGISTRY-ONE')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['toolbatch/DISPATCH-REGISTRY-ONE']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-dro-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'toolbatch',
          only: 'DISPATCH-REGISTRY-ONE',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-dro-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'DISPATCH-REGISTRY-ONE', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — 5-seed both-engine toolbatch sim run on loaded build host
  }
});
