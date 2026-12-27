import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-LAND-REPAIR-51754-PROOF runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-51754-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-51754-PROOF', seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(receipt.why).toEqual([]);
    expect(graphStatus).toBe('done');
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-51754-PROOF']);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
