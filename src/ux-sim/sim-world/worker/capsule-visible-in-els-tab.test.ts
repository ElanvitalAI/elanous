// CAPSULE-VISIBLE-IN-ELS-TAB — deterministic conformance test for W-CAPSULE-VISIBLE-IN-ELS-TAB across seeds 1-5 on legacy & graph.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('W-CAPSULE-VISIBLE-IN-ELS-TAB passes for seeds 1-5 on both legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-capsule-els-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'worker',
        seed,
        engine: 'both',
        only: 'W-CAPSULE-VISIBLE-IN-ELS-TAB',
        stateRoot: root,
        runId: `capsule-els-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'W-CAPSULE-VISIBLE-IN-ELS-TAB@graph:pass',
        'W-CAPSULE-VISIBLE-IN-ELS-TAB@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
