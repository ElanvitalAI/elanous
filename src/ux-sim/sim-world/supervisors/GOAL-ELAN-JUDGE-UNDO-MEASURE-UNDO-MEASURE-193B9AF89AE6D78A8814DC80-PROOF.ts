import { simWorldScenarios as c1Scenes } from './undo-measures-run-by-themselves-rest-c1.js';
import { simWorldDevices } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };

const C1 = 'UNDO-MEASURES-RUN-BY-THEMSELVES-REST-C1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-193B9AF89AE6D78A8814DC80-PROOF',
  title: 'The undo measurement records answer the judge for every missing C1 row',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const scene = c1Scenes.find(candidate => candidate.id === C1);
    if (!scene) return { ok: false, diff: `C1: shipped undo measurement scene ${C1} is missing` };
    const result = await scene.run(ctx);
    if (!result.ok) return { ok: false, diff: `C1: sealed undo records did not answer the judge: ${result.diff ?? result.reason ?? 'unknown'}` };
    ctx.recorder.event('undo.measure.judge-proof', { source: C1, sealed: true, answered: true });
    return { ok: true };
  },
}];
