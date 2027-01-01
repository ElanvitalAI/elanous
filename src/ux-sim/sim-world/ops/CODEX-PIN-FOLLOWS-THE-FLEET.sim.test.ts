import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('ops/CODEX-PIN-FOLLOWS-THE-FLEET on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'codex-fleet-'));
  try {
    const result = await runSimKit({ ref: 'ops/CODEX-PIN-FOLLOWS-THE-FLEET', seeds: [1, 2], isolate: 'sandbox', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.sandbox).toBe('sandbox');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 600_000);
