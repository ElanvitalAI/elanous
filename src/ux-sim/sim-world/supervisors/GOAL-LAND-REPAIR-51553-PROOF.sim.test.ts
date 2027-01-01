import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('main check repair and same-head landing proof run on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-51553-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-51553-PROOF',
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-51553-PROOF.json'),
      expectBaseFile: null, runDir });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
