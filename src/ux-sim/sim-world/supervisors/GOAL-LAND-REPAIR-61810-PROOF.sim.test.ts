import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR 61810 503 recovery runs through both supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61810-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-61810-PROOF', stateRoot: root,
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
