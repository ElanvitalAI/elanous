import { simWorldScenarios as existing } from './live-eyes-daemon-limit.js';
import { simWorldScenarios as concurrent } from './elan-ask-run-8f6549ac-bf00-4fac-b910-d39c512cba16-2-c3.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-8F6549AC-BF00-4FAC-B910-D39C512CBA16-2-C2',
  title: 'Daily talk limit across devices',
  async run(ctx) {
    const shared = await concurrent[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'concurrent') });
    if (!shared.ok) return shared;
    return existing[0]!.run(ctx);
  },
}];
