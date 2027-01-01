import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('both captain rehearsal paths work in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'captain-rehearsal-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'land', packRoot, only: 'GOAL-POST-LAND-CORE-59005-PROOF', seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/land/goal-post-land-core-59005-proof.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240_000);
