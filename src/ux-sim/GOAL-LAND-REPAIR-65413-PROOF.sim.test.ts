import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('thumbnail and changing view work together in both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65413-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'proof-65413', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-65413-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #65413
