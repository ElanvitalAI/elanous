import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the placement and repair scene runs through the world kernel', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-61116-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-61116-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-61116-PROOF.json'),
      expectBaseFile: null,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ scenario: 'GOAL-LAND-REPAIR-61116-PROOF', actual: 'pass', verdict: 'pass', diffFirstLine: null });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 120_000);
