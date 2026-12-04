import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('W-FLEET-CAPSULE-LADDER passes for seeds 1-5 on both engines through the kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-fleet-ladder-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({ worldId: 'worker', seed, engine: 'both', only: 'W-FLEET-CAPSULE-LADDER',
        stateRoot: root, runId: `fleet-ladder-${seed}`, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'W-FLEET-CAPSULE-LADDER@graph:pass', 'W-FLEET-CAPSULE-LADDER@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
