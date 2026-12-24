import { fixedCase, fixedExecution, outputCase } from './template-contract-cases.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-FIXED-REFUSED', title: 'TEMPLATE-FIXED-REFUSED',
  async run(ctx) {
    try {
      const passed = await fixedCase(true) && await outputCase() && await fixedExecution(ctx.universeRoot);
      ctx.recorder.event('template-contract', { passed });
      return passed ? { ok: true as const } : simWorldFailure('template contract not enforced', 'template contract not enforced');
    } catch (error) {
      return simWorldFailure(String(error), 'template contract not enforced');
    }
  },
}];
