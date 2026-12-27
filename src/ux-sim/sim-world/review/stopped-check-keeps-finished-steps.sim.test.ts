import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('stopped check scene on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'stopped-check-'));
  try {
    const result = await runSimKit({ ref: 'review/STOPPED-CHECK-KEEPS-FINISHED-STEPS', seeds: [1, 2], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
