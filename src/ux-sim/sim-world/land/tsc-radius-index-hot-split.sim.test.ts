import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit produces a green seven-day hot-split receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-tsc-index-split-'));
  try {
    const result = await runSimKit({
      ref: 'land/tsc-radius-index-hot-split',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt).toMatchObject({ verdict: 'green' });
    expect(result.receipt.scenes).toEqual(['HOT-FILE-SPLIT-INDEX-7BB4D4']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
