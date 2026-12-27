import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('desktop probe repair scene refuses red and stale receipts and lands same-head green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58403-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both',
      only: 'GOAL-LAND-REPAIR-58403-PROOF', stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
