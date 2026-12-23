import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-FU-RECOVERY-192F31F2A888419A19A5-226-PROOF passes on both engines across 5 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-226-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-RECOVERY-192F31F2A888419A19A5-226-PROOF';
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only,
        expectBaseFile: null,
        runId: `${only}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [only, 'legacy', 'green', 'pass', 'pass'],
        [only, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);
