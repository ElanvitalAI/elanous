import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('hand runtime selection completes on both SimKit engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-hand-runtime-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'hands',
      packRoot,
      only: 'HETERO-M1-VERB-ON-HAND-TAB-2',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/hands/hand-runtime-selection.json'),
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
