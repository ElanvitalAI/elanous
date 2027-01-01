import { simWorldScenarios as repairedScenarios } from './cause-elsewhere-8bae3767ec-2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65799-PROOF',
  title: 'The phone action list and private approval notice work together',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const target = repairedScenarios.find((one) => one.id === 'CAUSE-ELSEWHERE-8BAE3767EC-2');
    if (!target) return simWorldFailure('missing repaired phone scenario', 'C1');
    const result = await target.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('land-repair-65799.verified', { scenario: target.id });
    return { ok: true };
  },
}];