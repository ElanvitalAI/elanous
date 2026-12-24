import { simWorldScenarios as recoveryScenarios } from './goal-main-types-1c5fb06244c3-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-33B7401C7FBD-PROOF',
  title: 'Recovery grid type errors remain repaired',
  async run(ctx) {
    const recovery = recoveryScenarios[0];
    if (!recovery) return simWorldFailure('recovery proof missing', 'recovery proof missing');
    const result = await recovery.run(ctx);
    if (result.ok !== true) return simWorldFailure('recovery type repair failed', `${result.reason}: ${result.diff}`);
    ctx.recorder.event('recovery.main-types-33b7401c7fbd', { diagnostics: 0, outcome: 'passed' });
    return { ok: true as const };
  },
}];
