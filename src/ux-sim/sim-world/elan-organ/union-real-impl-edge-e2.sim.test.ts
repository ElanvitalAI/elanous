import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('union host lost mid-run is re-placed on another host and still publishes once', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-edge-e2-'));
  try {
    const result = await runSimKit({ ref: 'elan-organ/M5-UNION-REAL-IMPL-RUN-V3-EDGE-E2', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
