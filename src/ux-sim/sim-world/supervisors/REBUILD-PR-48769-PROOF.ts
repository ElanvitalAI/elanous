import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { replayUpgrade } from './GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF.js';
import { proveConcurrentPushRefusalSettlement } from './GOAL-TRAIN-CULPRIT-REBOARD-POSTLAND-CORE-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-48769-PROOF',
  title: 'Preserve concurrent pushes when settling refused train rows and retain handoff reboard boundaries',
  async run(ctx) {
    try {
      const postlandRoot = join(ctx.universeRoot, 'postland-core');
      const handoffRoot = join(ctx.universeRoot, 'after-handoff');
      mkdirSync(postlandRoot, { recursive: true });
      mkdirSync(handoffRoot, { recursive: true });
      const settlement = await proveConcurrentPushRefusalSettlement(postlandRoot);
      const takes = await replayUpgrade(handoffRoot);
      ctx.recorder.event('rebuild-pr-48769', { settlement, takes });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
