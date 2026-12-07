import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('Nexus Serve authorization passes on both SimKit engines', async () => {
  const runDir = mkdtempSync('/tmp/nexus-serve-sim-');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'machine-infra',
      packRoot: resolve(import.meta.dir, '../../worlds'),
      only: 'NEXUS-SERVE-TAILNET-AUTH',
      seed: 1,
      engine: 'both',
      expectFile: resolve(import.meta.dir, '../../worlds/sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
