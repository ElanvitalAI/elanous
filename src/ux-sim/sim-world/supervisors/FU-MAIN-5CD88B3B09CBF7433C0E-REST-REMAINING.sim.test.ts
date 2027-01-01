import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered scene preserves failure-log proof and rejects duplicate condition answers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-5cd88-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-5CD88B3B09CBF7433C0E-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['FU-MAIN-5CD88B3B09CBF7433C0E-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 60_000);
