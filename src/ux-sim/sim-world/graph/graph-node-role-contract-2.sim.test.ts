import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('graph GRAPH-NODE-ROLE-CONTRACT-2 scene passes through SimKit', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'graph-node-role-contract-2-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'graph',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'GRAPH-NODE-ROLE-CONTRACT-2',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/graph-node-role-contract-2.json'),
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
