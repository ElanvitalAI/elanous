import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('repair proof runs both security paths through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-63493-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'repair-63493', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63493-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
