import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`handoff partition restart seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'handoff-sim-'));
    try {
      const output = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
        only: 'FINDING-REPAIR-BROWSER-SPACE-SNAPSHOT-RESTORE', seed, engine: 'legacy',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/finding-repair-browser-space-snapshot-restore.json'),
        expectBaseFile: null, runDir,
      });
      expect(output.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
        { actual: 'pass', verdict: 'pass', diffFirstLine: null },
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 30000);
}
