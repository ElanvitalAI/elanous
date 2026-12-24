import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('matching batch and phase create one host disagreement through the sim world', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'host-disagreement-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops', only: 'FU-RECOVERY-AA905C03C00B52C5BFC4-82', engine: 'graph', seed: 1,
      packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(({ actual, verdict }) => [actual, verdict])).toEqual([['pass', 'pass']]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 45_000);
