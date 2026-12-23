import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as autopsyCases } from '../supervisors/GOAL-M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX-PROOF.js';
import { simWorldScenarios as liveCases } from '../elan-organ/m5-organ-live-startelan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ORGAN-AUTOPSY-NOT-DISSOLVED-FIX',
  title: 'Autopsy runs dissolve and live organ work produces output',
  async run(ctx) {
    const classes: unknown[] = [];
    for (const [index, scene] of autopsyCases.slice(0, 3).entries()) {
      const universeRoot = join(ctx.universeRoot, `autopsy-${index}`);
      mkdirSync(universeRoot, { recursive: true });
      const recorder = { ...ctx.recorder, event(name: string, data: Record<string, unknown>) {
        if (name === 'organ.autopsy') classes.push(data.cls);
        ctx.recorder.event(name, data);
      } };
      const result = await scene.run({ ...ctx, universeRoot, recorder });
      if (!result.ok) return result;
    }
    if (classes.length !== 3 || classes.filter(c => c === 'not-dissolved').length !== 0)
      return simWorldFailure(`Expected 3 run outcomes and 0 not-dissolved, got ${JSON.stringify(classes)}`);
    const liveRoot = join(ctx.universeRoot, 'live');
    mkdirSync(liveRoot, { recursive: true });
    return liveCases[0]!.run({ ...ctx, universeRoot: liveRoot });
  },
}];
