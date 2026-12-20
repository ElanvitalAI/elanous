import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the SimKit scene desktop/COEVO-WEAVE-LEDGER-TO-NODE is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'coevo-ledger-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/COEVO-WEAVE-LEDGER-TO-NODE', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['COEVO-WEAVE-LEDGER-TO-NODE']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
