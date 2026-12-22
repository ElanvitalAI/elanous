import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('live mock screen proof through the real verification route', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'screen-verify-live-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-COEVO-DESIGN-MOCK-SCREEN-VERIFY-LIVE-PROOF',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
