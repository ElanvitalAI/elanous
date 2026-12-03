import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('W-CAPSULE-REUSE-LAUNDER passes for seeds 1-5 on both engines through the kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-capsule-launder-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'worker',
        seed,
        engine: 'both',
        only: 'W-CAPSULE-REUSE-LAUNDER',
        stateRoot: root,
        runId: `capsule-launder-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'W-CAPSULE-REUSE-LAUNDER@graph:pass',
        'W-CAPSULE-REUSE-LAUNDER@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
