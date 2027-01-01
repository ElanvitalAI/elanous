import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('land repair 65150 proof runs the real landing path on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-65150-'));
  try {
    const result = await runSimWorlds({
      stateRoot, runId: 'land-repair-65150', worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-65150-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
