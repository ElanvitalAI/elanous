import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('canary probe protects every placement door on both engines', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'canary-repair-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-LAND-REPAIR-62426-PROOF', packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-62426-PROOF.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
