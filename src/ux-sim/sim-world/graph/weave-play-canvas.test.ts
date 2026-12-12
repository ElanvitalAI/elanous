import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

// 3 seeds × 5 scenes (▶ done · ⏭ from · ⏸ edit continue · set switch · edge 12) × 2 engines.
for (const seed of [1, 2, 3]) {
  test(`seed ${seed}: weave canvas Play scenes`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'weave-play-canvas-'));
    try {
      const output = await runSimWorldPackInProcess({ world: 'graph', packRoot: SIM_WORLD_PACK_ROOT, only: 'WEAVE-PLAY-CANVAS', seed, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/weave-play-canvas.json'), expectBaseFile: null, runDir });
      expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
