import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('design/DOCS-OUT-NEUTRAL-TREE runs through the export command', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-neutral-tree-'));
  try {
    const result = await runSimKit({ ref: 'design/DOCS-OUT-NEUTRAL-TREE', seeds: [1, 2, 3], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['DOCS-OUT-NEUTRAL-TREE']);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000); // wait-reason: SimKit loads the full graph and runs three isolated project fixtures.
