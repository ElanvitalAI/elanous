import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('refused shipments and scene titles coexist', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'repair-65886-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', only: 'GOAL-LAND-REPAIR-65886-PROOF', packRoot, runDir, seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-65886-PROOF.json'), expectBaseFile: null });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
