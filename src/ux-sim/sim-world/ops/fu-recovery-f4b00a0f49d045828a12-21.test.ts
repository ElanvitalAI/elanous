import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('REVIEW reports judge shortages only for outstanding fleet evidence', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'review-judge-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops',
      only: 'FU-RECOVERY-F4B00A0F49D045828A12-21',
      engine: 'graph',
      seed: 1,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(({ actual, verdict }) => [actual, verdict])).toEqual([['pass', 'pass']]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 45_000);
