import { join } from 'node:path';
import { simWorldScenarios as c1Scenes } from '../land/post-land-core-58518-rest-c1.js';
import { simWorldScenarios as e1Scenes } from '../land/post-land-core-58518-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

// PR #61763: exercise the landed repair and its original boundaries in separate universes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61763-PROOF',
  title: 'Missing PR counts hold repair without changing the measured land front',
  async run(ctx) {
    const checks = [
      { scenes: c1Scenes, id: 'POST-LAND-CORE-58518-REST-C1', root: 'missing-counts' },
      { scenes: e1Scenes, id: 'POST-LAND-CORE-58518-REST-E1', root: 'original-boundaries' },
    ];
    for (const check of checks) {
      const scene = check.scenes.find(s => s.id === check.id);
      if (!scene) return { ok: false, reason: 'required post-land proof missing', diff: check.id };
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, check.root) });
      ctx.recorder.event('rebuild-pr-61763-check', { id: check.id, result });
      if (result.ok !== true) return { ok: false, reason: `post-land proof failed: ${check.id}`, diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
