import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-61624-PROOF runs cleanup through both house names', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-61624-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', engine: 'graph', seed: 1,
      only: 'GOAL-LAND-REPAIR-61624-PROOF', stateRoot, runId: 'land-61624', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['GOAL-LAND-REPAIR-61624-PROOF', 'pass', null],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
