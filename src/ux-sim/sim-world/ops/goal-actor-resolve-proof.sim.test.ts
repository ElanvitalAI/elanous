import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('chaos GOAL-ACTOR-RESOLVE-PROOF passes across seeds 1-5 on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'chaos-actor-resolve-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const output = await runSimWorldPackInProcess({
        world: 'chaos',
        packRoot: SIM_WORLD_PACK_ROOT,
        only: 'GOAL-ACTOR-RESOLVE-PROOF',
        seed,
        engine: 'both',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/chaos/goal-actor-resolve-proof.json'),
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
