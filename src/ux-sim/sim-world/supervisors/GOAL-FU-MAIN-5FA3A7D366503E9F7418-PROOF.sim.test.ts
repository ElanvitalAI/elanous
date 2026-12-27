import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const SCENE = 'GOAL-FU-MAIN-5FA3A7D366503E9F7418-PROOF';

test('supervisors/GOAL-FU-MAIN-5FA3A7D366503E9F7418-PROOF passes on both engines across repeated seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-5fa3-proof-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) {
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
