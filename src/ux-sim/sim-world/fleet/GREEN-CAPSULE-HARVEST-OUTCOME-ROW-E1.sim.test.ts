import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

for (const seed of [1, 2, 3, 4, 5]) test(`whole harvest edge row seed ${seed}`, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'harvest-edge-row-'));
  try {
    const result = await runSimKit({ ref: 'fleet/GREEN-CAPSULE-HARVEST-OUTCOME-ROW-E1', seeds: [seed], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
