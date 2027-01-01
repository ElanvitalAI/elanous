import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`repair carries current review seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'repair-carry-'));
  try {
    const summary = await runSimWorlds({ worldId: 'land', seed, engine: 'graph',
      only: 'OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX', expectBaseFile: null,
      runId: 'repair-carry-proof', stateRoot, isolate: 'inline' });
    expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
    expect(summary.scenarios.map(({ scenario, verdict }) => [scenario, verdict])).toEqual([
      ['OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
