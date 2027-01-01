import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { replayUpgrade } from './GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF.js';
import { proveConcurrentPushRefusalSettlement } from './GOAL-TRAIN-CULPRIT-REBOARD-POSTLAND-CORE-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48769-PROOF',
  title: 'PR #48769 merged with origin/main preserves concurrent pushes and handoff drain boundaries',
  async run(ctx) {
    try {
      const postlandRoot = join(ctx.universeRoot, 'postland-core');
      const handoffRoot = join(ctx.universeRoot, 'after-handoff');
      mkdirSync(postlandRoot, { recursive: true });
      mkdirSync(handoffRoot, { recursive: true });
      const settlement = await proveConcurrentPushRefusalSettlement(postlandRoot);
      const takes = await replayUpgrade(handoffRoot);
      ctx.recorder.event('land-repair-48769', { settlement, takes });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
