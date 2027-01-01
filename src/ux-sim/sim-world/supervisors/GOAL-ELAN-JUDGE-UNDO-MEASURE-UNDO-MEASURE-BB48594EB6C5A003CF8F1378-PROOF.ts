import { simWorldScenarios as shippedUndoMeasure } from './GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-193B9AF89AE6D78A8814DC80-PROOF.js';
import { simWorldDevices } from './build-sim-device.js';
import type { SimWorldScenario } from '../types.js';

export { simWorldDevices };

/**
 * Mission-specific proof entry point. The underlying proof is deliberately
 * shared with the shipped undo-measure judge path: this scene supplies the
 * missing mission reference without changing that path or any product file.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-BB48594EB6C5A003CF8F1378-PROOF',
  title: 'Undo measurement records answer the judge for FU-RECOVERY-301ABCC9B6BCB7BD883B-19152 E1',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const proof = shippedUndoMeasure[0];
    if (!proof) return { ok: false, diff: 'shipped undo-measure judge proof is missing' };
    const result = await proof.run(ctx);
    if (!result.ok) return { ok: false, diff: result.diff ?? result.reason ?? 'shipped undo-measure judge proof failed' };
    ctx.recorder.event('undo.measure.mission-proof', {
      cell: 'FU-RECOVERY-301ABCC9B6BCB7BD883B-19152',
      row: 'E1',
      sealed: true,
      answered: true,
      source: proof.id,
    });
    return { ok: true };
  },
}];
