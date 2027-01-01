import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered scene runs the security policy regression and the complete original suite', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-247d-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-247D33A4F0EB6461CC08-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    if (receipt.totals.failures) throw new Error(JSON.stringify(receipt));
    expect(receipt.scenes).toEqual(['FU-MAIN-247D33A4F0EB6461CC08-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 180_000);
