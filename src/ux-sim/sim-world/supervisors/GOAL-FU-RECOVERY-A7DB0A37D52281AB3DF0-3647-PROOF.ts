import { canaryChecks } from './goal-case-repair-a7db0a37-3647-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A7DB0A37D52281AB3DF0-3647-PROOF',
  title: 'Canary failure diagnostics reach the graph without masking failure',
  async run(ctx) {
    const actual = await canaryChecks(ctx.universeRoot);
    const expected: Record<string, boolean> = {
      'failed stdout': true,
      'failed exit': true,
      'failed graph diagnostic': true,
      'unmeasured stdout': true,
      'unmeasured exit': true,
      'unmeasured graph diagnostic': true,
      'passing stdout': true,
      'passing exit and stderr': true,
      'status unchanged': true,
    };
    ctx.recorder.event('canary.diagnostics', { actual, expected });
    const mismatches = Object.entries(expected).filter(([key, value]) => actual[key] !== value);
    if (Object.keys(actual).length !== Object.keys(expected).length || mismatches.length) {
      return simWorldFailure(`Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
    }
    return { ok: true };
  },
}];
