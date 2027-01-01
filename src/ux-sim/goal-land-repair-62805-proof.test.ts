import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('the repair preserves injected launch and handles lost members on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'repair-62805-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'repair-62805', worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-62805-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
