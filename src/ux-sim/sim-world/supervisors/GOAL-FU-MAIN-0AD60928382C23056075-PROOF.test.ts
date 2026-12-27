import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the recovery proof runs the recorded scenario on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-main-0ad609-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-MAIN-0AD60928382C23056075-PROOF',
      runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-FU-MAIN-0AD60928382C23056075-PROOF.json'),
      expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);
