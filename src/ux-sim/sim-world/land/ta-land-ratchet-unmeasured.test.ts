import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the eight-repeat ratchet incident recovers in both SimKit engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'sim-ratchet-unmeasured-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'land',
      packRoot,
      only: 'TA-LAND-LAND-RATCHET-UNMEASURED',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/land/ta-land-ratchet-unmeasured.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
