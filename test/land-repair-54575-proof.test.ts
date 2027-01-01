import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureConfigRoot } from '../src/ux-sim/sim-world/supervisors/fixture-config-root.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 54575 proves request recovery and same-head review', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-54575-'));
  const restoreConfig = fixtureConfigRoot(join(stateRoot, 'simkit-config'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-54575-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(({ scenario, engine, verdict }) => ({ scenario, engine, verdict }))).toEqual([
      { scenario: 'GOAL-LAND-REPAIR-54575-PROOF', engine: 'legacy', verdict: 'pass' },
      { scenario: 'GOAL-LAND-REPAIR-54575-PROOF', engine: 'graph', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { restoreConfig(); rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
