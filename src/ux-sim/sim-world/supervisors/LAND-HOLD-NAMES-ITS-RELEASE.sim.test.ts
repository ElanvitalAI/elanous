import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('LAND-HOLD-NAMES-ITS-RELEASE yields a green SimKit receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-land-hold-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/LAND-HOLD-NAMES-ITS-RELEASE', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({
      graphStatus, verdict: receipt.verdict, events: receipt.events,
      diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []),
    }).toMatchObject({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['LAND-HOLD-NAMES-ITS-RELEASE']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
