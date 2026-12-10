import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('guardian GUARDIAN-ORGANS-FOUR-LOAD-SHED passes across seeds 1-5 on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'guardian-organs-four-load-shed-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const output = await runSimWorldPackInProcess({
        world: 'guardian',
        packRoot: SIM_WORLD_PACK_ROOT,
        only: 'GUARDIAN-ORGANS-FOUR-LOAD-SHED',
        seed,
        engine: 'both',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/guardian-organs-four-load-shed.json'),
        expectBaseFile: null,
        runDir: join(runDir, `seed-${seed}`),
      });
      expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
        ['legacy', 'pass', 'pass'],
        ['graph', 'pass', 'pass'],
      ]);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
