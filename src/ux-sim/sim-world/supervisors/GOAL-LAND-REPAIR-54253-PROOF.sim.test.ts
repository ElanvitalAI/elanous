import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR 54253 repair proof runs on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-54253-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-LAND-REPAIR-54253-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-54253-PROOF.json'),
      expectBaseFile: null,
      runDir,
    });

    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);
