import { runPolicyChangeGate } from '../../elan-sim/policy-change-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62123-PROOF',
  title: 'PR #62123 liaison-map policy gate passes all registered scenes',
  async run({ recorder }) {
    const gate = await runPolicyChangeGate(['graphs/policies/liaison-map.yaml']);
    const passed = gate.results
      .filter(r => r.receipt?.verdict === 'pass')
      .map(r => r.receipt!.scene);
    const failed = gate.results
      .filter(r => r.receipt?.verdict !== 'pass')
      .map(r => ({
        scene: r.receipt?.scene ?? r.file,
        reason: r.receipt?.reason ?? r.errors.join('; '),
      }));

    recorder.event('policy-change-gate.liaison-map', { passedCount: passed.length, failed });

    if (passed.length !== 14 || failed.length !== 0 || !passed.includes('JUDGE-BUTLER-UNOWNED-HOLD')) {
      return simWorldFailure(`expected 14 passing scenes including JUDGE-BUTLER-UNOWNED-HOLD, got ${JSON.stringify({ passed, failed })}`);
    }
    return { ok: true };
  },
}];
