import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('land repair 63191 keeps both playbook routes and paired evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63191-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63191', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63191-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
