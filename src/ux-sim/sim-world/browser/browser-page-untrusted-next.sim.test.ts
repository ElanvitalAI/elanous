import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

// 출처: BROWSER-PAGE-UNTRUSTED-NEXT contract proof_budget.seeds = 2.
for (const seed of [1, 2]) {
  test(`eight injection forms at the live browser entry point, seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'page-untrusted-next-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'browser', seed, engine: 'both', only: 'BROWSER-PAGE-UNTRUSTED-NEXT', runDir,
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
      });
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
        { verdict: 'pass', diff: null }, { verdict: 'pass', diff: null },
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}
