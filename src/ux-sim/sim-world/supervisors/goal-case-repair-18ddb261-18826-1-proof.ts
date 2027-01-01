import assert from 'node:assert/strict';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as desktopScenes } from '../desktop/wingrid-bounded-multi-target.js';
import type { SimWorldScenario } from '../types.js';

const id = 'WINGRID-SENTENCE-TO-MANY-HAS-A-LIMIT';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-18DDB261-18826-1-PROOF',
  title: 'Registered desktop fanout scene proof',
  async run(ctx) {
    const ref = resolveSimKitPackRef(`desktop/${id}`);
    assert.equal(ref.world, 'desktop');
    assert.deepEqual(ref.scenes, [id]);
    const row = loadSimWorldPack('desktop', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(scene => scene.id === id);
    assert.equal(row?.module, 'src/ux-sim/sim-world/desktop/wingrid-bounded-multi-target.ts');
    const result = await desktopScenes[0]!.run({ ...ctx, world: 'desktop', scenarioId: id });
    assert.deepEqual(result, { ok: true });
    return { ok: true };
  },
}];
