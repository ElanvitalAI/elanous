import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('remote account proof runs on both supervisors engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-51390-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'repair-51390', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-51390-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
