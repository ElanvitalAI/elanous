import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('DOCS-TAB-FRAME opens and switches documents without losing edits', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-tabs-'));
  try {
    const result = await runSimKit({ ref: 'design/DOCS-TAB-FRAME', seeds: [1, 2, 3], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000); // wait-reason: cold imports and both simulation engines
