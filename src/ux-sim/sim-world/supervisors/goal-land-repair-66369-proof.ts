import { simWorldScenarios as appCardDetailScenes } from '../pwa/apps-card-detail.js';
import { simWorldScenarios as recoveryScenes } from './goal-fu-recovery-c3c5a367b1b741b9bfe7-13010-proof.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GOAL-LAND-REPAIR-66369-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'App detail repair runs through the shipped card and detail path',
  async run(ctx) {
    const shipped = appCardDetailScenes.find((scene) => scene.id === 'APPS-CARD-DETAIL');
    if (!shipped) return { ok: false, diff: 'APPS-CARD-DETAIL shipped scenario is missing' };
    const result = await shipped.run(ctx);
    if (!result.ok) return { ok: false, diff: result.diff };
    const recovery = recoveryScenes.find((scene) => scene.id === 'GOAL-FU-RECOVERY-C3C5A367B1B741B9BFE7-13010-PROOF');
    if (!recovery) return { ok: false, diff: 'Recovery scenario is missing' };
    const recoveryResult = await recovery.run(ctx);
    if (!recoveryResult.ok) return { ok: false, diff: recoveryResult.diff };
    ctx.recorder.event('land-repair-66369-proof', { source: shipped.id, recovery: recovery.id });
    return { ok: true };
  },
}];
