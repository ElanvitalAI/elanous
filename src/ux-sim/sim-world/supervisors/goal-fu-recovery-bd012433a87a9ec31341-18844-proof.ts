// The fleet recovery proof enters the registered PWA scene, which exercises the actual app-card door.
import { strict as assert } from 'node:assert';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios as phoneScenes } from '../pwa/apps-phone-publish-undo.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-BD012433A87A9EC31341-18844-PROOF',
  title: 'Phone app publish and undo recovery proof',
  async run(ctx) {
    assert.equal(simWorldScenes('pwa')?.has('APPS-PHONE-PUBLISH-UNDO'), true, 'PWA scene must be registered');
    assert.equal(sceneModule('pwa', 'APPS-PHONE-PUBLISH-UNDO'), 'src/ux-sim/sim-world/pwa/apps-phone-publish-undo.ts');
    const scene = phoneScenes.find(item => item.id === 'APPS-PHONE-PUBLISH-UNDO');
    assert.ok(scene, 'registered phone scene must exist');
    const result = await scene.run(ctx);
    assert.equal(result.ok, true, result.ok ? undefined : result.reason);
    ctx.recorder.event('recovery.phone-scene', { registered: true, result: 'passed' });
    return { ok: true };
  },
}];
