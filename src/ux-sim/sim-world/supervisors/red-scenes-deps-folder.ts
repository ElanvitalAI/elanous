// RED-SCENES-DEPS-FOLDER: exercise both existing capsule scenes through the real fleet path.
import { join } from 'node:path';
import { capsuleDepsScene } from '../fleet/subagent-capsule-deps.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-DEPS-FOLDER',
  title: 'Capsule dependency links stay sealed inside the simulator sandbox',
  async run(ctx) {
    for (const name of ['reuse', 'new-lockfile'] as const) {
      const result = await capsuleDepsScene(join(ctx.universeRoot, name), name);
      ctx.recorder.event('capsule-deps-proof', { name, ...result });
      if (result.ok !== true) return simWorldFailure(`capsule dependencies ${name} mismatch`, JSON.stringify(result));
    }
    return { ok: true as const };
  },
}];
