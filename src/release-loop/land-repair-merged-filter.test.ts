import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/ops/wip1-release-merged-land-repair-2.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('work next drops merged LAND-REPAIR cells and still offers open or unknown repairs', async () => {
  const universeRoot = mkdtempSync(join('/tmp', 'merged-repair-filter-'));
  try {
    const scene = simWorldScenarios[0]!;
    const ctx: SimWorldScenarioContext = {
      universeRoot,
      world: 'ops',
      scenarioId: scene.id,
      engine: 'legacy',
      seed: 1,
      recorder: createSimWorldRecorder({
        dir: universeRoot, world: 'ops', scenario: scene.id, engine: 'legacy', seed: 1,
      }),
      random: () => 0.5,
      device: (id) => { throw new Error(`Unexpected device: ${id}`); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
