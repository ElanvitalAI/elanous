import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('GOAL-LAND-REPAIR-62988-PROOF', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-62988-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-62988-PROOF', seeds: [1],
      engine: 'graph', isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { process.exitCode = 0; rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
