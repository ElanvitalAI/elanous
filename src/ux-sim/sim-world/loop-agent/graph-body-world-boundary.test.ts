import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('graph-body construction passes the registered SimKit scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'graph-body-world-boundary-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'loop-agent/graph-body-world-boundary',
      cell: 'CHAIN-CUT-UX-SIM-WORLD-4',
      seeds: [1, 2],
      engine: 'both',
      isolate: 'inline',
      parent,
      // This scene reads graph definitions and never binds a socket.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect({ graphStatus, events: receipt.events, diffs: receipt.runs.map(row => row.firstDiff) }).toMatchObject({
      graphStatus: 'done',
      diffs: [null, null],
    });

    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['CHAIN-CUT-UX-SIM-WORLD-4']);
    expect(receipt.runs.map(row => row.verdicts)).toEqual([
      { graph: 'pass', legacy: 'pass' },
      { graph: 'pass', legacy: 'pass' },
    ]);
    expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
