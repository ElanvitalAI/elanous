import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('LAND-REPAIR-61922 proof runs through the registered SimKit door', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-61922-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-61922-PROOF',
      seeds: [1], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-61922-PROOF']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
