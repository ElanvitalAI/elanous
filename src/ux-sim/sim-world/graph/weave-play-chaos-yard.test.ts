import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('both engines play the three chaos cards and verify their ledger', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'weave-chaos-scene-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'graph', packRoot: SIM_WORLD_PACK_ROOT, only: 'WEAVE-PLAY-CHAOS-YARD', seed: 1, engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/weave-play-chaos-yard.json'), expectBaseFile: null, runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
