import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered incident scene measures five seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'incident-own-cell-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GREEN-INCIDENT-NEEDS-ITS-OWN-CELL',
      seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GREEN-INCIDENT-NEEDS-ITS-OWN-CELL']);
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000);
