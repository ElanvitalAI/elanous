import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('A desktop PR runs its design·desktop scenes through sim run --touched', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-desktop-visual-regression-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'SIMKIT-DESKTOP-VISUAL-REGRESSION',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/simkit-desktop-visual-regression.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
