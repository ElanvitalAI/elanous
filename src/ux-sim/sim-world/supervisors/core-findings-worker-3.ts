import { simWorldScenarios as canary } from './CANARY-OBSERVE-CLOCK-FROM-START.js';
import { localSalvage } from '../elan-organ/GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF.js';
import { runStaticReviewScene } from '../elan-organ/subagent-verify-l1.js';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-WORKER-3',
  title: 'Canary start clock, no-change harvest, and strict snapshot reads',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'canary'), { recursive: true });
    const clock = await canary[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'canary') });
    if (!clock.ok) return clock;
    const harvest = await localSalvage({ ...ctx, universeRoot: join(ctx.universeRoot, 'harvest') }, 'empty');
    if (!harvest.ok) return harvest;
    return runStaticReviewScene('non-string', (name, row) => ctx.recorder.event(name, row));
  },
}];
