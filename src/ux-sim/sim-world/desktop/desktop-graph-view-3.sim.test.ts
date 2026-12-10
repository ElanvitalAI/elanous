import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('DESKTOP-GRAPH-VIEW-3 desktop action starts a graph template through SimKit', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'desktop-graph-view-3-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'desktop',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'DESKTOP-GRAPH-VIEW-3',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/desktop/desktop-graph-view-3.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
