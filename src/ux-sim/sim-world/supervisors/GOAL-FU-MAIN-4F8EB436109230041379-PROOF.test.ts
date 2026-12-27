import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('guardian main repair scene is registered and passes', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'guardian-main-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy',
      only: 'GOAL-FU-MAIN-4F8EB436109230041379-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-FU-MAIN-4F8EB436109230041379-PROOF.json'),
    });
    expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
