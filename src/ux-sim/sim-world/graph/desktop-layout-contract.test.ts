import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit verifies the desktop layout contract of the four modes', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-desktop-layout-contract-'));
  try {
    const result = await runSimKit({
      ref: 'graph/desktop-layout-contract',
      seeds: [1, 2, 3],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['DESKTOP-LAYOUT-CONTRACT']);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
