import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the registered baseline scene exposes the production hand dispatch gap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-registry-scene-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'elan-organ', only: 'HAND-REGISTRY-BASELINE', engine: 'legacy', seed: 1,
      runDir: root, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(rows).toMatchObject([{ scenario: 'HAND-REGISTRY-BASELINE', verdict: 'pass' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
