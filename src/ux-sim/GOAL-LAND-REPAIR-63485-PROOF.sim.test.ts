import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('decision history and late notice proof runs in both sim engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63485-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'proof-63485', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63485-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
