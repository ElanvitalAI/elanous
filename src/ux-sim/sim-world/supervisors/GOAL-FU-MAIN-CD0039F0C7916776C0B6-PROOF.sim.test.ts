import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const scene = 'GOAL-FU-MAIN-CD0039F0C7916776C0B6-PROOF';

test('owner reset-ticket proof passes on both engines across repeated seeds', async () => {
  const stateRoot = mkdtempSync(join('/tmp', 'fu-main-cd0039-proof-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: scene,
        expectBaseFile: null,
        runId: `${scene}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.engine, row.expected, row.actual, row.verdict])).toEqual([
        [scene, 'legacy', 'green', 'pass', 'pass'],
        [scene, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);