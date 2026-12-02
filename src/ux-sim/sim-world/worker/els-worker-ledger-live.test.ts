import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('W-ELS-LEDGER-LIVE passes for seeds 1-5 on both engines through the kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-els-ledger-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({ worldId: 'worker', seed, engine: 'both', only: 'W-ELS-LEDGER-LIVE',
        stateRoot: root, runId: `els-ledger-live-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'W-ELS-LEDGER-LIVE@graph:pass', 'W-ELS-LEDGER-LIVE@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
