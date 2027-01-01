// SPOT-NO-PAID-KEY: drive the shipped guardian and hand-proof paths with synthetic cloud and lease ports.
import { runSpotImplementScene } from '../fleet/spot-implement-role.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-NO-PAID-KEY',
  title: 'A spot hand requests only the headquarters relay lease',
  async run(ctx) {
    ctx.recorder.step('spot-hand-leases');
    const result = await runSpotImplementScene(ctx.universeRoot);
    const checks = [
      { name: 'no lease before proof', actual: [result.first.roles, result.first.leases], expected: [['gate', 'test'], []] },
      { name: 'proof grants hand with only the relay lease', actual: result.proof, expected: { outcome: 'ok', roles: ['gate', 'test', 'hand'], family: 'golden-aws', prs: [777], leases: ['spot-aws-sim-1:brain-relay'] } },
      { name: 'next host grants hand with only its relay lease', actual: result.second, expected: { host: 'spot-aws-sim-2', roles: ['gate', 'test', 'hand'], leases: ['spot-aws-sim-2:brain-relay'] } },
    ];
    for (const check of checks) {
      const ok = JSON.stringify(check.actual) === JSON.stringify(check.expected);
      ctx.recorder.event('spot-no-paid-key.check', { ...check, ok });
      if (!ok) return simWorldFailure(`${check.name}: expected ${JSON.stringify(check.expected)}, got ${JSON.stringify(check.actual)}`);
    }
    return { ok: true };
  },
}];
