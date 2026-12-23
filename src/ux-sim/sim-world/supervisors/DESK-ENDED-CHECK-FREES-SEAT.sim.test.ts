import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('DESK-ENDED-CHECK-FREES-SEAT and JUDGE-LANDED-SHARE-SMALL-LANE pass on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sc117-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const [worldId, only] of [
      ['supervisors', 'DESK-ENDED-CHECK-FREES-SEAT'],
      ['judge', 'JUDGE-LANDED-SHARE-SMALL-LANE'],
    ] as const) {
      const summary = await runSimWorlds({
        worldId,
        seed: 1,
        engine: 'both',
        only,
        expectBaseFile: null,
        runId: only,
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
});
