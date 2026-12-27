import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const SCENE = 'GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF';

test('supervisors/GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF passes on both engines across repeated seeds', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === SCENE)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-e2b8-proof-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: SCENE,
        expectBaseFile: null,
        runId: `${SCENE}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.engine, row.expected, row.actual, row.verdict])).toEqual([
        [SCENE, 'legacy', 'green', 'pass', 'pass'],
        [SCENE, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
