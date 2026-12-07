import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit verifies the registry split with a seven-day overlap receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-registry-split-'));
  try {
    const result = await runSimKit({
      ref: 'graph/in-process-registry-hot-split',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['HOT-FILE-SPLIT-IN-PROCESS-REGISTRY-39ADA3']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
