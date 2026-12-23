import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF runs through SimKit pack discovery and yields a green receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rail-nolabel-install-stall-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect({
      graphStatus,
      verdict: receipt.verdict,
      diffs: receipt.runs.flatMap((run) => (run.firstDiff ? [run.firstDiff] : [])),
    }).toMatchObject({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
