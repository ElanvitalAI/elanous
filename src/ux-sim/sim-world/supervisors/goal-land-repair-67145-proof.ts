import { strict as assert } from 'node:assert';
import { simWorldScenarios as originalScenes } from './cause-elsewhere-b91f907b9e.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67145-PROOF',
  title: 'TA trigger and test state provenance remain together',
  async run(ctx) {
    const source = process.env.ELANOUS_STATE_DIR_SOURCE;
    const state = process.env.ELANOUS_STATE_DIR;
    const result = await originalScenes[0]!.run(ctx);
    assert.equal(process.env.ELANOUS_STATE_DIR, state, 'scene restores the original state root');
    assert.equal(process.env.ELANOUS_STATE_DIR_SOURCE, source, 'scene restores the original provenance');
    return result;
  },
}];
