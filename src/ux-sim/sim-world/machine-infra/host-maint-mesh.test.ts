import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('registered host maintenance mesh scene passes on both engines across five seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-maint-mesh-scene-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorldPackInProcess({
        world: 'machine-infra',
        only: 'WORKER-HOST-SSH-MESH-3',
        engine: 'both',
        seed,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        expectBaseFile: null,
        runDir: join(root, String(seed)),
      });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'],
        ['graph', 'pass', 'pass'],
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
