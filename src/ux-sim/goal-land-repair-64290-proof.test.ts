import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from './sim-world/kernel.js';

test('document planning and the ratchet pass through the supervisor scene', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-64290-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-64290-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-64290-PROOF.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map(row => row.diffFirstLine ?? row.verdict)).toEqual(['pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120000);
