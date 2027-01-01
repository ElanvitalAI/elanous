import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('WEAVE-PLAY-CANVAS uses the real graph and Play APIs', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'weave-play-canvas-ops-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'ops', packRoot: SIM_WORLD_PACK_ROOT, only: 'WEAVE-PLAY-CANVAS-OPS', seed: 1, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/weave-play-canvas.json'), expectBaseFile: null, runDir });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
