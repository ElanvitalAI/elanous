import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('old RES residue clears without resetting the hand’s heartbeat WIP', async () => {
  const runDir = mkdtempSync(resolve(tmpdir(), 'work-release-residue-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorldPackInProcess({
      world: 'hands',
      packRoot,
      expectFile: resolve(packRoot, 'expect/hands/work-release-residue.json'),
      only: 'WORK-RELEASE-RESIDUE-39960',
      seed: 1,
      engine: 'both',
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
