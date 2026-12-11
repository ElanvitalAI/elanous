import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('OP-ELAN-VIEW-PROOF passes across seeds 1..3', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  for (const seed of [1, 2, 3]) {
    const runDir = mkdtempSync(join(scratch, `op-elan-view-s${seed}-`));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'loop-agent',
        only: 'OP-ELAN-VIEW-PROOF',
        runDir,
        seed,
        engine: 'legacy',
        packRoot: SIM_WORLD_PACK_ROOT,
        expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/loop-agent/op-elan-view-proof.json'),
      });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }
}, 60_000);
