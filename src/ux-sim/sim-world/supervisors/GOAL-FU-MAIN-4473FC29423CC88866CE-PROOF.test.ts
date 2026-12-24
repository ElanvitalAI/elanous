import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('federation main repair proof runs through both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-main-repair-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-FU-MAIN-4473FC29423CC88866CE-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-4473FC29423CC88866CE-PROOF.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);
