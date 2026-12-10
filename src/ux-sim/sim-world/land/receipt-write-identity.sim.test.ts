import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test.each(['RECEIPT-WRITE-IDENTITY', 'RECEIPT-WRITE-IDENTITY-EDGE'])('%s runs through the land product entrance', async (scenario) => {
  const runDir = mkdtempSync(join(tmpdir(), 'receipt-write-identity-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'land', seed: 1, engine: 'graph', only: scenario, runDir,
      packRoot: worlds, expectFile: join(worlds, 'expect', 'land', 'receipt-write-identity.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);
