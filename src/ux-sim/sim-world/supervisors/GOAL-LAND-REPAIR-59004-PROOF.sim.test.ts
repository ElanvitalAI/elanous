import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #59004 repair scene proves recovery and same-head green landing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59004-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-59004-PROOF',
      engine: 'legacy', seed: 1, stateRoot: root, runId: 'repair-proof', isolate: 'inline', expectBaseFile: null });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-59004-PROOF', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
