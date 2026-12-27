import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('desktop repair and landing admission run through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-57492-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-57492-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(graphStatus).toBe('done');
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-57492-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : [])).toEqual([]);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
