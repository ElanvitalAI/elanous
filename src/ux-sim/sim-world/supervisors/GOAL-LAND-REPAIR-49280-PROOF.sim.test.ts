import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the repair proof exercises host comparison and same-head landing admission', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-49280-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-49280-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(r => r.firstDiff ? [r.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-49280-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
