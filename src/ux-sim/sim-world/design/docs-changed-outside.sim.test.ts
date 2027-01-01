import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit design/DOCS-CHANGED-OUTSIDE, seeds 1..3', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-doc-versions-'));
  try {
    const result = await runSimKit({ ref: 'design/DOCS-CHANGED-OUTSIDE', seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    if (result.receipt.verdict !== 'green') console.error(JSON.stringify(result.receipt, null, 2));
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 90_000); // wait-reason: three scenes each wait for visible-page polling
