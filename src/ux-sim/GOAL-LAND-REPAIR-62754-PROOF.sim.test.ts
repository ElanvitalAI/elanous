import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('land repair 62754 exercises the shell approval gate on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62754-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62754', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62754-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
