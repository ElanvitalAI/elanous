import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { scenarioId, seeds, testTimeoutMs } from '../../ux-sim/sim-world/land/train-classify-red-same-sig-culprit.js';

test('solo-red disposition in the test universe for all declared seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-classify-red-'));
  try {
    for (const seed of seeds) {
      const result = await runSimWorlds({
        worldId: 'land', seed, engine: 'graph', only: scenarioId, stateRoot: root, runId: `recheck-${seed}`,
        expectBaseFile: null, isolate: 'inline', env: { ELANOUS_CONFIG_DIR: root },
      });
      expect(result.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
        .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, testTimeoutMs);
