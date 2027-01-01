import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('TERMINALS-SPLIT-SIMPLY-REST-C3 keeps its desktop pack and expect row aligned', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-59566-pack-'));
  try {
    const packRoot = resolve(import.meta.dir, '../src/ux-sim/worlds');
    const result = await runSimWorldPackInProcess({
      world: 'desktop',
      seed: 1,
      engine: 'graph',
      only: 'TERMINALS-SPLIT-SIMPLY-REST-C3',
      runDir,
      packRoot,
      expectFile: join(packRoot, 'expect/desktop/terminals-split-simply-rest-c3.json'),
      expectBaseFile: null,
    });
    expect(result.rows).toEqual([expect.objectContaining({
      scenario: 'TERMINALS-SPLIT-SIMPLY-REST-C3', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null,
    })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
