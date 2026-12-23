import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-ELAN-TRAIN-MANAGER-CLEAR-49408-D8279E732F6D-PROOF yields a green SimKit receipt', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'clear-49408-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-ELAN-TRAIN-MANAGER-CLEAR-49408-D8279E732F6D-PROOF',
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
    expect(receipt.scenes).toEqual(['GOAL-ELAN-TRAIN-MANAGER-CLEAR-49408-D8279E732F6D-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
