import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('body temporary folder cleanup runs through the supervisor world', async () => {
  const id = 'BODY-TMP-CLEANED';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'body-tmp-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'body-tmp-proof', expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result));
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000); // 출처: src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-54645-PROOF.sim.test.ts
