import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('the deadline recovery and wait reason ratchet run through the supervisor scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-scene-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/LAND-REPAIR-53473-REST-REMAINING', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
