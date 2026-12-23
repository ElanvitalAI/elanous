import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('train rehosts missing node-pty and preflight crashes but rejects a missing local import', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'train-rehost-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'guardian', packRoot, only: 'TRAIN-HOST-ENV-RED-AS-CAR-FAULT', seed: 1, engine: 'graph',
      expectFile: join(packRoot, 'sim-world-expect.json'), expectBaseFile: null, runDir,
    });
    // Keep the scenario's own explanation when its verdict differs on another host.
    expect(rows.map(row => [row.scenario, row.actual, row.verdict]), JSON.stringify(rows)).toEqual([
      ['TRAIN-HOST-ENV-RED-AS-CAR-FAULT', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
