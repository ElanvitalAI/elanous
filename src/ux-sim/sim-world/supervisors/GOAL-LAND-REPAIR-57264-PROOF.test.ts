import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { carryAcrossMain } from '../../../kit/receipt-carry/index.js';

test('both queue scenes survive together on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-57264-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT, only: 'GOAL-LAND-REPAIR-57264-PROOF',
      seed: 1, engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-57264-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict, diffFirstLine }) => ({ engine, actual, verdict, diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diffFirstLine: null },
      { engine: 'graph', actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);

test('current across-main result respects overlap and re-gate state', () => {
  expect(carryAcrossMain({ stands: false, measured: 'overlapping' }, () => 'none').verdict).toBe('rerun');
  expect(carryAcrossMain({ stands: false, measured: 'overlapping' }, () => 'failed').verdict).toBe('aside');
  expect(carryAcrossMain({ stands: false, measured: 'overlapping' }, () => 'done').verdict).toBe('carry');
  expect(carryAcrossMain({ stands: true, measured: 'disjoint' }, () => 'failed').verdict).toBe('carry');
});
