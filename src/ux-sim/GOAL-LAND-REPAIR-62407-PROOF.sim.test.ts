import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both incident and capacity proofs run through the simulation kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62407-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62407', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62407-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    const original = await runSimWorlds({ stateRoot: root, runId: 'original-proof', worldId: 'supervisors', only: 'GOAL-MAIN-TYPES-E10B4F8647DC-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(original.ok).toBe(true);
    expect(original.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
