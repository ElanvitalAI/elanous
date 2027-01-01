import { simWorldScenarios as shippedUndoMeasure } from './GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-193B9AF89AE6D78A8814DC80-PROOF.js';
import { simWorldDevices } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-EC77247EDAF00AC1248CD66C-PROOF',
  title: 'Undo measurement records answer the judge for MAIN-TYPES-D5230B51A528 E1',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const proof = shippedUndoMeasure[0];
    if (!proof) return { ok: false, diff: 'shipped undo-measure judge proof is missing' };
    const result = await proof.run(ctx);
    if (!result.ok) return { ok: false, diff: result.diff ?? result.reason ?? 'shipped undo-measure judge proof failed' };
    ctx.recorder.event('undo.measure.mission-proof', {
      cell: 'MAIN-TYPES-D5230B51A528',
      row: 'E1',
      sealed: true,
      answered: true,
      source: proof.id,
    });
    return { ok: true };
  },
}];
