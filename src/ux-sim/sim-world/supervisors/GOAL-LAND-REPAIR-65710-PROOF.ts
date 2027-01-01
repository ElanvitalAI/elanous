import { opsNumber } from '../../../kit/ops-values/reader.js';
import { simWorldScenarios as judgeFleetScenarios } from '../fleet/promise-kept-judge-via-fleet-body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65710-PROOF',
  title: 'Judge fleet capacity and the PR scenario agree at the live entry point',
  async run(ctx) {
    const cap = opsNumber('judge-butler-shards.yaml#body_max', ctx.universeRoot);
    if (cap !== 80) return simWorldFailure(`judge body policy expected 80, observed ${cap}`);
    const scenario = judgeFleetScenarios.find(item => item.id === 'PROMISE-KEPT-JUDGE-VIA-FLEET-BODY');
    if (!scenario) return simWorldFailure('PROMISE-KEPT-JUDGE-VIA-FLEET-BODY is not registered');
    const result = await scenario.run(ctx);
    if (!result.ok) return simWorldFailure(`judge fleet scenario failed: ${result.diff}`);
    ctx.recorder.event('judge.fleet.repair-proof', { bodyMax: cap, scenario: scenario.id, outcome: 'pass' });
    return { ok: true };
  },
}];
