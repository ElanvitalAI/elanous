import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both Nexus devices run through the registered supervisors proof on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-66358-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-66358', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-66358-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #66358
}, 120000);
