import { expect, test } from 'bun:test';
import { loadSimWorldPack } from '../../src/ux-sim/sim-world/pack-loader.js';
import { resolveDupScenes } from '../../src/ux-sim/sim-world/pack-dup-resolve.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../../src/ux-sim/sim-world/world-registry.js';

const SCENE = 'CELL-LANDED-SORTS-ITS-OTHER-PRS';

test('landed-cell world aliases share one implementation owner', () => {
  const owners = (['supervisors', 'fleet'] as const).flatMap(world => loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios
    .filter(scenario => scenario.id === SCENE)
    .map(scenario => ({ world, module: scenario.module })));
  expect(owners).toEqual([
    { world: 'supervisors', module: 'src/ux-sim/sim-world/supervisors/cell-landed-sorts-its-other-prs.ts' },
    { world: 'fleet', module: 'src/ux-sim/sim-world/supervisors/cell-landed-sorts-its-other-prs.ts' },
  ]);
  expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT).filter(resolution => resolution.id === SCENE)).toEqual([]);
});
