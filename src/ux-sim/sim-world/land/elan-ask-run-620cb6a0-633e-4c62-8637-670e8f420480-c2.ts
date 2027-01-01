import { simWorldScenarios as priorScenes } from './win-receipt-plan-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-620CB6A0-633E-4C62-8637-670E8F420480-C2',
  title: 'Preserve the Windows receipt planning scene checks',
  async run(ctx) {
    const prior = priorScenes.find(scene => scene.id === 'WIN-RECEIPT-PLAN-BATCH');
    if (!prior) return simWorldFailure('old-scene-missing', 'WIN-RECEIPT-PLAN-BATCH');
    ctx.recorder.step('preserve-receipt-plan-checks');
    return prior.run(ctx);
  },
}];
