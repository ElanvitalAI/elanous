import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('unnamed retries close with a cause on seeds 1-3', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'promise-close-cause-'));
  try {
    const result = await runSimKit({ ref: 'fleet/PROMISE-KEPT-CLOSE-NAMES-ITS-CAUSE', seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
