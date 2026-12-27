import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('fleet ended tree cleanup runs through the fleet world', async () => {
  const id = 'FLEET-ENDED-TREE-GOES';
  expect(loadSimWorldPack('fleet', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'fleet-ended-tree-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', only: id, engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'fleet-ended-tree-proof', expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result));
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000); // 출처: src/ux-sim/sim-world/fleet/GOAL-LAND-REPAIR-54645-PROOF.sim.test.ts
