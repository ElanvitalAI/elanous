import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-57630-PROOF runs on both supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-57630-proof-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-57630-PROOF', stateRoot: root,
      runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
