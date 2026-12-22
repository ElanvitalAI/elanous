import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

// Two contract seeds, repeated to catch observer scheduling/state leakage.
for (const scene of ['surfaces', 'repaint', 'origin']) for (const seed of [1, 2]) for (let repeat = 0; repeat < 3; repeat++) {
  test(`capture secret mask ${scene}: seed ${seed}, repeat ${repeat}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'capture-mask-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'browser', seed, engine: 'graph', only: `BROWSER-CAPTURE-SECRET-MASK-${scene}`, runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
      });
      expect(result.rows.length).toBe(1);
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine })))
        .toEqual(Array.from({ length: 1 }, () => ({ verdict: 'pass', diff: null })));
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
