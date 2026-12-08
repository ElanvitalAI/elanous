import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('M4-RESERVED-ADMISSION-REFUSED passes across supervisors seeds 1..5', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  for (const seed of [1, 2, 3, 4, 5]) {
    const runDir = mkdtempSync(join(scratch, `m4-reserved-refused-s${seed}-`));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'supervisors',
        only: 'M4-RESERVED-ADMISSION-REFUSED',
        runDir,
        seed,
        engine: 'legacy',
        packRoot: SIM_WORLD_PACK_ROOT,
        expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/m4-reserved-admission-refused.json'),
      });
      expect(rows.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }
});
