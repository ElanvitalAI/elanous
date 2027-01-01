import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit design/DOCS-PACK-LOOK-FIRST', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-pack-look-first-'));
  try {
    const result = await runSimKit({ ref: 'design/DOCS-PACK-LOOK-FIRST', seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000); // wait-reason: three simulation runs prove the stranger archive remains read-only
