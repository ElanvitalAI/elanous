// GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL — the guardian disaster scenes (the table lives in kit/res-organs/world-scenes.ts — the chaos door
// `guardian-world` replays the same scenes).
import type { SimWorldScenario } from '../types.js';
import { SCENES, runScene } from '../../../kit/res-organs/world-scenes.js';
export { HYPS, POLICY, SCENES, calm, runScene, type Scene, type SceneResult } from '../../../kit/res-organs/world-scenes.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-WORLD-ROWS-DISASTERS',
  title: 'Guardian disaster scenes: each 12-09 incident becomes a row → a delegated act (or an incident) → the world recovers',
  async run(ctx) {
    const results = SCENES.map(runScene);
    ctx.recorder.event('guardian-world-rows', { results });
    const bad = results.filter(r => !r.ok);
    return bad.length ? { ok: false, diff: bad.map(r => `${r.id}: ${r.why}`).join(' | ') } : { ok: true };
  },
}];
