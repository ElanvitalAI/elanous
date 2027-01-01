import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { loadSimWorldPack } from './sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './sim-world/world-registry.js';

const id = 'GOAL-LAND-REPAIR-64199-PROOF';
test('64199 proof runs the real harvest and inbox on both engines', async () => {
  expect(loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(scene => scene.id === id)).toEqual([{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64199-PROOF.ts' }]);
  const root = mkdtempSync(join(tmpdir(), 'land-64199-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-64199', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
