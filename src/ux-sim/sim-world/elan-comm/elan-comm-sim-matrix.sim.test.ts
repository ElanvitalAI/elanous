import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit reconciles all 100 communication cases with zero failures', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-comm-matrix-'));
  try {
    const result = await runSimKit({
      ref: 'elan-comm/ELAN-COMM-SIM-MATRIX',
      seeds: [1],
      engine: 'both',
      parallel: 1,
      isolate: 'inline',
      parent,
      // This scene exercises the filesystem ledger and starts no listeners.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.scenes).toEqual(['ELAN-COMM-SIM-MATRIX']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
