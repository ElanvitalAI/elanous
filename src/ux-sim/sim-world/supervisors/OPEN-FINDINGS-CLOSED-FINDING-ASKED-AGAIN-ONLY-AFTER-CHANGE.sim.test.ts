import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('standard merge provenance is measured with two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'merge-provenance-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: 'supervisors/OPEN-FINDINGS-CLOSED-FINDING-ASKED-AGAIN-ONLY-AFTER-CHANGE', seeds: [1, 2], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) }).toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
