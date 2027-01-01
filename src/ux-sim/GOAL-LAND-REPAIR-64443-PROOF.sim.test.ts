import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('away card keeps the main cutoff and refreshes after another look', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64443-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-64443', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64443-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64443
}, 120_000);
