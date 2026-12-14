import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../ux-sim/sim-world/kernel.js';

test('the decomposition graph replans, runs dependency waves, and routes small goals to launch', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fleet-decompose-sim-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'fleet',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'HOT-FILE-SPLIT-FLEET-DECOMPOSE-GRAPH-C02727',
      seed: 1,
      engine: 'graph',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(rows.map((row) => [row.actual, row.observedReason])).toEqual([['pass', null]]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
