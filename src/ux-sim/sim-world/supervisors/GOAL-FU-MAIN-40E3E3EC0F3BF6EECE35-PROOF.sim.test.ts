import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-FU-MAIN-40E3E3EC0F3BF6EECE35-PROOF yields a green SimKit receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-fu-main-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-FU-MAIN-40E3E3EC0F3BF6EECE35-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['GOAL-FU-MAIN-40E3E3EC0F3BF6EECE35-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
