import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { loadSimWorldPack } from './sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './sim-world/world-registry.js';

const id = 'GOAL-LAND-REPAIR-63988-PROOF';
test('63988 proof runs through the capsule guard on both engines', async () => {
  expect(loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(scene => scene.id === id)).toEqual([{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63988-PROOF.ts' }]);
  const root = mkdtempSync(join(tmpdir(), 'land-63988-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-63988', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
