import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('PR #56650 state-dir provenance repair and landing receipt scene runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-56650-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-56650-PROOF',
      seeds: [1],
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-56650-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
