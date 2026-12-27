import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`FU-EDGE-ATELIER-GEN3D-RECOVER-E1 seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'gen3d-scene-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'simkit', seed, engine: 'legacy', only: 'FU-EDGE-ATELIER-GEN3D-RECOVER-E1', runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: 'src/ux-sim/worlds/expect/simkit/fu-edge-atelier-gen3d-recover-e1.json',
        expectBaseFile: null,
      });
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toMatchObject({ actual: 'pass', verdict: 'pass', diffFirstLine: null });
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 15000);
}
