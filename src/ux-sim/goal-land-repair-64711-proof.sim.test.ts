import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

// source: #64711
const timeout = 120_000;
test('text transforms and chosen buttons work together on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64711-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-64711', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64711-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, timeout);
