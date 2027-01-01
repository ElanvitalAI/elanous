import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('memory-seat proof runs through both sim engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-64541-world-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'proof-64541', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64541-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64541
}, 120_000);
