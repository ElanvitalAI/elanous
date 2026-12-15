import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the doctor proof passes through SimKit on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'doctor-rx-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'BOTTLENECK-DOCTOR-RX-ROW-AND-PROBES',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/bottleneck-doctor-rx-row-and-probes.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
