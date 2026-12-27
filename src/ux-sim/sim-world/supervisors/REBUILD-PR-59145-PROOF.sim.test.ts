import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('stopped check recovery and checkpoint boundaries on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rebuild-59145-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/REBUILD-PR-59145-PROOF', seeds: [1, 2], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
