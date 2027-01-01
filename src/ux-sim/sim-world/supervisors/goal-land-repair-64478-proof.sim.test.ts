import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// source: #64478
test('the notice and conditions repair runs through the product', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-64478-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', runId: 'land-repair-64478', only: 'GOAL-LAND-REPAIR-64478-PROOF', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(summary.scenarios.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([{ actual: 'pass', verdict: 'pass' }]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
