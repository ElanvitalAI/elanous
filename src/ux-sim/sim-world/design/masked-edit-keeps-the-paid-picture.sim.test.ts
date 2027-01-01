import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('masked edit keeps the paid picture in two seeded worlds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-masked-edit-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'design/MASKED-EDIT-KEEPS-THE-PAID-PICTURE', seeds: [1, 2],
      isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(receipt.verdict).toBe('green');
    expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0, xfail: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
