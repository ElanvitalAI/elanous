import { fixedCase, protectedCase } from './template-contract-cases.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-OPEN-GATE-REFUSED', title: 'TEMPLATE-OPEN-GATE-REFUSED',
  async run(ctx) {
    try {
      const passed = await protectedCase();
      ctx.recorder.event('template-contract', { passed });
      return passed ? { ok: true as const } : simWorldFailure('template contract not enforced', 'template contract not enforced');
    } catch (error) {
      return simWorldFailure(String(error), 'template contract not enforced');
    }
  },
}];
