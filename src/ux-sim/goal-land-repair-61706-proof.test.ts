import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { loadSimWorldPack } from './sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './sim-world/world-registry.js';

const id = 'GOAL-LAND-REPAIR-61706-PROOF';

test('mission overlap proof runs through both engines', async () => {
  const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(scene => scene.id === id)).toEqual([{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-61706-PROOF.ts' }]);
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61706-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-repair-61706', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null, null],
      ['graph', 'pass', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
