import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`KIT-KNOWHOW-CALLERS-AGREE seed ${seed} passes both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kit-knowhow-kernel-'));
    try {
      const result = await runSimWorlds({ worldId: 'memory', seed, engine: 'both', only: 'KIT-KNOWHOW-CALLERS-AGREE', stateRoot: root, runId: `kit-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(({ scenario, engine, verdict }) => [scenario, engine, verdict])).toEqual([
        ['KIT-KNOWHOW-CALLERS-AGREE', 'legacy', 'pass'],
        ['KIT-KNOWHOW-CALLERS-AGREE', 'graph', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
