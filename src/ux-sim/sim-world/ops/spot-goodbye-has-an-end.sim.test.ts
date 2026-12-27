import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as packRoot } from '../world-registry.js';

for (const seed of [1, 2, 3]) {
  test(`ops/SPOT-GOODBYE-HAS-AN-END seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'spot-goodbye-test-'));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'ops', seed, engine: 'graph', only: 'SPOT-GOODBYE-HAS-AN-END', runDir, packRoot,
        expectFile: join(packRoot, 'expect/ops/spot-goodbye-has-an-end.json'), expectBaseFile: null,
      });
      expect(rows).toEqual([expect.objectContaining({ scenario: 'SPOT-GOODBYE-HAS-AN-END', verdict: 'pass' })]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 60_000);
}
