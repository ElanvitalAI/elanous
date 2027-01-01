import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered scene checks loop launches and duplicate condition answers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'wbn-remaining-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-C1FB874FFE82DBCA1FC9-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['FU-MAIN-C1FB874FFE82DBCA1FC9-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
