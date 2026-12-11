import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`guardian/CODEX-MIRROR-HQ-SKIPPED passes both engines seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-codex-mirror-hq-'));
    try {
      const result = await runSimWorlds({ worldId: 'guardian', seed, engine: 'both', only: 'CODEX-MIRROR-HQ-SKIPPED', stateRoot, runId: `codex-mirror-hq-s${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'CODEX-MIRROR-HQ-SKIPPED', 'pass', null],
        ['graph', 'CODEX-MIRROR-HQ-SKIPPED', 'pass', null],
      ]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
