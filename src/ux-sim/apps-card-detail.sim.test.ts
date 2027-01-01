import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

for (const seed of [1, 2, 3]) {
  test(`pwa/APPS-CARD-DETAIL seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'app-detail-'));
    try {
      const result = await runSimWorlds({ worldId: 'pwa', seed, engine: 'both', only: 'APPS-CARD-DETAIL', stateRoot, runId: `app-detail-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 240000);
}
