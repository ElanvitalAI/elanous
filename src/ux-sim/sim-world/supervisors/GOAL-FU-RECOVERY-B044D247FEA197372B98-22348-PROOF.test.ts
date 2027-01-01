import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('a refused mission is kept for HQ shipment', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'recovery-kept-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', only: 'GOAL-FU-RECOVERY-B044D247FEA197372B98-22348-PROOF', packRoot, runDir, seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-FU-RECOVERY-B044D247FEA197372B98-22348-PROOF.json'), expectBaseFile: null });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
