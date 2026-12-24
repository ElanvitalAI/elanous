import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('recovery test, pinned re-placement and open PR harvest in both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-FU-MAIN-4D67C6043888A7B42FAD-PROOF', seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null,
    });
    if (!result.receipt.runs.length) throw new Error(JSON.stringify(result.receipt));
    expect(result.receipt.runs.map(({ verdicts, firstDiff }) => ({ verdicts, firstDiff }))).toEqual([
      { verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
    ]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
