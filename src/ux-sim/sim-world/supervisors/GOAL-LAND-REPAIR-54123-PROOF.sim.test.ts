import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('PR 54123 merged organ paths and landing receipt proof', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-54123-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-54123-PROOF', seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-54123-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
