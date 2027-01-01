import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('both picture brush doors preserve an unjoined paid result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-59731-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'repair-59731', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-59731-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
