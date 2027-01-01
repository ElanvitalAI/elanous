import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('a made app is not started on Linux and runs closed in on a Mac: the registered supervisors proof on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64500-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-64500', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64500-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64500
}, 120000);
