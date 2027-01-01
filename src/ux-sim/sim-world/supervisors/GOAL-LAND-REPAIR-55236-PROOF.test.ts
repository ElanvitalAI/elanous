import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('land repair 55236 exercises the grid and same-head landing proof', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-55236-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-55236-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'GOAL-LAND-REPAIR-55236-PROOF', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
