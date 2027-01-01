import { observeRefusedSave } from '../../../../apps/pwa/src/test-devices/goal-main-types-35c901da1aff-proof';
import { simWorldFailure, type SimWorldScenario } from '../types';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-35C901DA1AFF-PROOF',
  title: 'A refused document save explains invalid state metadata',
  async run(ctx) {
    const observed = await observeRefusedSave();
    ctx.recorder.event('refused-save', observed);
    if (observed.requests.join(',') !== 'GET,PUT' || observed.message !== 'The lines at the top of this file cannot be read, so it was not saved. Your text is still here.' || observed.text !== 'Edited' || !observed.dirty) {
      return simWorldFailure('invalid metadata save', `expected refusal and preserved dirty text; got ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
