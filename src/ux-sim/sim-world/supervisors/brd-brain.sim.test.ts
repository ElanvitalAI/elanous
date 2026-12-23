import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const world of ['ops', 'supervisors'] as const) {
  test(`${world}/BRD-BRAIN runs through the registered simulation entrypoint`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'brd-brain-sim-'));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world, only: world === 'ops' ? 'BRD-BRAIN' : 'BRD-BRAIN-SUPERVISOR', runDir, seed: 1, engine: 'both',
        packRoot: SIM_WORLD_PACK_ROOT,
        expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, `expect/${world}/brd-brain.json`),
      });
      expect(rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
        ['legacy', 'pass', 'pass'],
        ['graph', 'pass', 'pass'],
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 60_000);
}
