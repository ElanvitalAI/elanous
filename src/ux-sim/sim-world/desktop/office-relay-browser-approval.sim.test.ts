import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2]) for (const edge of ['PROOF', 'SELECTOR-DRIFT', 'CARD-TIMEOUT', 'SECURE-DESKTOP']) {
  test(`office relay approval: ${edge}: seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'browser-action-card-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'desktop', seed, engine: 'both', only: `GOAL-OFFICE-RELAY-BROWSER-APPROVAL-STEP-${edge}`,
        runDir, packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
      });
      expect(result.rows.map(row => row.verdict))
        .toEqual(['pass', 'pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
