import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered split proof checks both real scene paths and duplicate answers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-2d7fb-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-2D7FBFCFCF1B7CF0A8C9-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    if (receipt.verdict !== 'green') console.error(JSON.stringify(receipt, null, 2));
    expect(receipt.scenes).toEqual(['FU-MAIN-2D7FBFCFCF1B7CF0A8C9-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
