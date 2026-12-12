import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('graph CANVAS-LAYOUT-FILE runs in both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'canvas-layout-file-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'graph', packRoot: SIM_WORLD_PACK_ROOT, only: 'CANVAS-LAYOUT-FILE',
      seed: 1, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/canvas-layout-file.json'),
      expectBaseFile: null, runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000); // in-process-cli spawn timeout
