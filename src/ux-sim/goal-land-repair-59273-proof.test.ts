import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('merged supervisor assertions and current review reach landing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59273-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-59273-PROOF', stateRoot: root, runId: 'repair-59273', expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
