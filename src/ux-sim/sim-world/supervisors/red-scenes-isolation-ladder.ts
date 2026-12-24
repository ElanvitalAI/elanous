// Historical replay on this host (one seed, both engines): 07eeb12c00^ passes the
// mixed fleet scene; 07eeb12c00 fails it when TMPDIR crosses a symlink. The L2a
// overlay code registered the canonical path but looked up the uncanonicalized path,
// refusing the bodies (row.mounts undefined). This was a product bug, repaired by
// 36905ae196 (canonicalize the overlay root). Ops at its introduction e30d1b7771
// showed the same L2a refusal; replay through canonical TMPDIR passes both scenes.
// 7bde638fe1^ passes concurrent and missing-values; 7bde638fe1 adds snapshot/CoW
// attempts and concurrent fails with folders=6, not 2. The scene counted attempts as
// body folders; 6dd7a9a666 corrected the scene count. c7fc17708c later changes the
// L0 refusal string; 3399798f21 updates the stale ops assertion and CoW setup.
// These are distinct causes, not one common first-red commit.
// Mutation replay: change every observed L0 body workspace to L1 at each scene's
// body callback, run each original scene at seed 1 with both engines, then restore.
// Concurrent failed with counts [0,1,0,2]; missing-values [0,1,0,1]; mixed
// [0,12,3,2]; ops failed with "Unexpected body workspace levels". This mutation
// measures the existing scene assertions, not workspace enforcement itself.
import { join } from 'node:path';
import { ladderScene, simWorldScenarios as fleetScenes } from '../fleet/capsule-isolation-ladder.js';
import { simWorldScenarios as opsScenes } from '../ops/capsule-isolation-ladder-v2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-ISOLATION-LADDER',
  title: 'Isolation ladder scenes retain body-level checks',
  async run(ctx) {
    for (const id of ['CAPSULE-ISOLATION-LADDER-CONCURRENT', 'CAPSULE-ISOLATION-LADDER-MISSING-VALUES',
      'GOAL-CAPSULE-ISOLATION-LADDER-V2-PROOF', 'CAPSULE-ISOLATION-LADDER-V2']) {
      const scene = [...fleetScenes, ...opsScenes].find(s => s.id === id);
      if (!scene) return simWorldFailure('missing isolation scene', id);
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, id), scenarioId: id });
      if (!result.ok) return simWorldFailure(`isolation scene failed: ${id}`, JSON.stringify(result));
    }
    for (const name of ['concurrent', 'missing-values', 'mixed'] as const) {
      const mutated = await ladderScene(join(ctx.universeRoot, `mutated-${name}`), name, true);
      if (mutated.ok) return simWorldFailure('wrong isolation level accepted', name);
    }
    return { ok: true as const };
  },
}];
