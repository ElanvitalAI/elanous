import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`registered archived guard closure runs on ${engine}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'land-archive-scene-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'land', seed: 1, engine, only: 'LAND-GUARD-ARCHIVE-DEPS-IMPORT-CLOSURE', runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
      });
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([{ verdict: 'pass', diff: null }]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
