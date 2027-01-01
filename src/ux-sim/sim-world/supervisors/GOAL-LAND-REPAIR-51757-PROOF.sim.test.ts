import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('goal replan repair is registered and runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-51757-'));
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-51757-PROOF', seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(graphStatus, JSON.stringify(receipt)).toBe('done');
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-51757-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
