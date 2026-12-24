import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('recovery proof executes the named test and re-places through both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-main-537a-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-FU-MAIN-537A31FB18B94D7A5F1A-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-MAIN-537A31FB18B94D7A5F1A-PROOF.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 600_000);
