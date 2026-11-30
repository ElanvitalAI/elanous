import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// REMOTE-UPDATE-TRANSPORT: «원격 탭 update-all → 새 build · 실패 = 사건» on seeds 1–5 × both engines.
for (const only of ['E-REMOTE-SEATLESS-MIGRATE', 'E-REMOTE-FAIL-INCIDENT', 'E-REMOTE-CATCHUP-ACTOR']) {
  test(`${only} passes on seeds 1-5 and both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-world-els-transport-'));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const result = await runSimWorlds({ worldId: 'els', seed, engine: 'both', only, stateRoot: root,
          runId: `els-remote-transport-${only}-${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict])).toEqual([[only, 'legacy', 'pass'], [only, 'graph', 'pass']]);
        expect(result.ok).toBe(true);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
