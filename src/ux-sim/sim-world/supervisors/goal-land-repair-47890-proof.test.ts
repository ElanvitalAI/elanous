import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('repair hand and fleet proof runs through the supervisors pack', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-47890-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-47890-PROOF',
      seed: 1, engine: 'legacy', expectFile: join(packRoot, 'expect/supervisors/goal-repair-47890-proof.json'),
      expectBaseFile: null, runDir });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120000);
