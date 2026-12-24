import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('repair proof runs the behavior and landing admission on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-49086-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-49086-PROOF',
      stateRoot: root, runId: 'repair-proof', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
