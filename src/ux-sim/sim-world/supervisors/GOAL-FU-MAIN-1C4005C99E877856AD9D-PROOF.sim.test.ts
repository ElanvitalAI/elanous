import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('supervisors/GOAL-FU-MAIN-1C4005C99E877856AD9D-PROOF runs BOARD-DEVBUMP-FAIL on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-main-1c40-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-FU-MAIN-1C4005C99E877856AD9D-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-1C4005C99E877856AD9D-PROOF.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
