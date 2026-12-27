import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('already-green main regression proof runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-fu-main-c0b60f-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-FU-MAIN-C0B60F617AF01A8A5960-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['GOAL-FU-MAIN-C0B60F617AF01A8A5960-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
