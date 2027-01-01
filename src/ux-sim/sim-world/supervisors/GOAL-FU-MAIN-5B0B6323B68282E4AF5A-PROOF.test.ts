import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the recovery proof runs the recorded scenario on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-main-5b0b-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-MAIN-5B0B6323B68282E4AF5A-PROOF',
      runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-FU-MAIN-5B0B6323B68282E4AF5A-PROOF.json'),
      expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);
