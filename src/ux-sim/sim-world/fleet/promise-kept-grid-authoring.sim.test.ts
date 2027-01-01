import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// Changes: tests only — update the existing simulation's reader session fixtures for the current grid review contract; no product behavior changes.
for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3]) {
  test(`fleet/PROMISE-KEPT-GRID-AUTHORING ${engine} seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'promise-grid-'));
    try {
      const result = await runSimWorlds({ worldId: 'fleet', only: 'PROMISE-KEPT-GRID-AUTHORING', stateRoot, runId: `promise-${engine}-${seed}`, engine, seed, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.verdict, row.observedReason])).toEqual([['pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}
