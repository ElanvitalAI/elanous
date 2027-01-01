import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from './sim-world/kernel.js';

test('sleep and wake retain manifest and request metrics through the host', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-65889-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-65889-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-65889-PROOF.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.diffFirstLine ?? row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120000); // source: #65889 — the scene starts and stops real child services.
