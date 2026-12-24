import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('council repair scene exercises stale, red, conflict and same-head green admission on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-51730-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-51730-PROOF', seed: 1,
      engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-51730-PROOF.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
