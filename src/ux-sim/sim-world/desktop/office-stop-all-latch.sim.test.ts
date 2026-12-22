import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess } from '../kernel.js';

test.each(['GOAL-OFFICE-STOP-ALL-LATCH-PROOF', 'OFFICE-STOP-ALL-LATCH-RECONNECT',
  'OFFICE-STOP-ALL-LATCH-OWNER'])('desktop/%s', async only => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-stop-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop', seed: 1, engine: 'graph', only, runDir, packRoot,
      expectFile: join(packRoot, 'expect/desktop/office-stop-all-latch.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: only, verdict: 'pass' })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
