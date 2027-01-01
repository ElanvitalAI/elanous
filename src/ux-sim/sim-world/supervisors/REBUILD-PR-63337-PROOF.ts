// REBUILD-PR-63337-PROOF — exercise the shipped «Look at This» live-talk scene as supervisor evidence.
// Source PR: #63337 (head bf791e788b703d25af53ff08f45f7d455453b825).
import assert from 'node:assert/strict';
import { simWorldScenarios as desktopScenes } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63337-PROOF',
  title: 'Talk live about the window being looked at from the Look at This card',
  async run(ctx) {
    const scene = desktopScenes.find((candidate) => candidate.id === 'LIVE-EYES-TALK');
    assert.ok(scene, 'the shipped LIVE-EYES-TALK boundary scene is registered');
    const result = await scene.run(ctx);
    assert.deepEqual(result, { ok: true }, 'the original live-talk behavior remains green');
    ctx.recorder.event('supervisors.rebuild-pr-63337-proof', {
      seed: ctx.seed,
      sourcePr: 63337,
      sourceHead: 'bf791e788b703d25af53ff08f45f7d455453b825',
      scene: 'desktop/LIVE-EYES-TALK',
    });
    return { ok: true };
  },
}];
