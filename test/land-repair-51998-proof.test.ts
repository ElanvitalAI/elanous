import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair scene exercises reconciliation and same-head admission', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-51998-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-51998-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'GOAL-LAND-REPAIR-51998-PROOF', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);
