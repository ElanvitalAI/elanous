import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered scene checks pregate pins and rejects duplicate answers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-2ddba-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-2DDBA4B755DBBB4396D6-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    if (receipt.totals.failures) throw new Error(JSON.stringify(receipt));
    expect(receipt.scenes).toEqual(['FU-MAIN-2DDBA4B755DBBB4396D6-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
