import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfigRoot } from '../src/ux-sim/sim-world/supervisors/fixture-config-root.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 54577 keeps share and receipt paths working', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-54577-'));
  const restoreConfig = fixtureConfigRoot(join(stateRoot, 'simkit-config'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-54577-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'GOAL-LAND-REPAIR-54577-PROOF', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { restoreConfig(); rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
