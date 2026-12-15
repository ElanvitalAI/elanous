import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of [
  'REBUILD-LAUNCH-CWD-STALE',
  'REBUILD-LAUNCH-CWD-STALE-EDGES',
  'REBUILD-LAUNCH-CWD-STALE-EVENT',
]) {
  test(id, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'rebuild-launch-test-'));
    try {
      const summary = await runSimWorlds({
        worldId: 'land',
        seed: 1,
        engine: 'graph',
        only: id,
        expectBaseFile: null,
        runId: 'rebuild-launch-proof',
        stateRoot,
        isolate: 'inline',
      });
      expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
      expect(summary.scenarios.map(({ scenario, verdict }) => [scenario, verdict])).toEqual([[id, 'pass']]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
