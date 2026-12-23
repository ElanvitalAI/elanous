import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-LAND-REPAIR-49144-PROOF yields a green SimKit receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-notary-repair-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-49144-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      // The scene never opens sockets. Keep its port bookkeeping local to this run.
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({
      graphStatus, verdict: receipt.verdict, events: receipt.events,
      diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []),
    }).toMatchObject({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.runs.map(run => run.verdicts)).toEqual([{ legacy: 'pass', graph: 'pass' }]);
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-49144-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
