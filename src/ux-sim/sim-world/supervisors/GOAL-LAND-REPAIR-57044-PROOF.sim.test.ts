import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('landing repair exercises wide checks and the real tick on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-57044-'));
  const exitCode = process.exitCode;
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-57044-PROOF', seeds: [1], engine: 'both', parent,
      isolate: 'sandbox', publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(receipt.runs.map(row => [row.verdicts.legacy, row.verdicts.graph, row.firstDiff])).toEqual([['pass', 'pass', null]]);
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
    process.exitCode = exitCode ?? 0;
  }
}, 120000);
