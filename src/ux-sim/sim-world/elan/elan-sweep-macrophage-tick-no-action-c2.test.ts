import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('macrophage quiet ticks and recurring breach windows meet the registered expectation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'macrophage-recurrence-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'elan', packRoot: SIM_WORLD_PACK_ROOT, only: 'ELAN-SWEEP-MACROPHAGE-TICK-NO-ACTION-C2',
      seed: 1, engine: 'legacy',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/elan/elan-sweep-macrophage-tick-no-action-c2.json'),
      expectBaseFile: null, runDir,
    });
    expect(output.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
      { actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
