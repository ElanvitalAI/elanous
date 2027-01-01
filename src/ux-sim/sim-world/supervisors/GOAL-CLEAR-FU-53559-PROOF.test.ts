import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the clear proof runs the track-env matrix on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'clear-fu-53559-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-CLEAR-FU-53559-PROOF',
      runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-CLEAR-FU-53559-PROOF.json'),
      expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240000);
