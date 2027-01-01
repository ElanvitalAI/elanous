import { resolve } from 'node:path';
import { runPolicyChangeGate } from '../../elan-sim/policy-change-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50880-PROOF',
  title: 'The trigger policy gate runs the full cadence world',
  async run(ctx) {
    const gate = await runPolicyChangeGate(['graphs/policies/trigger-registry.yaml'], root);
    const scenes = gate.results.map(result => [result.receipt?.scene, result.receipt?.verdict]);
    ctx.recorder.event('policy-gate', { exitCode: gate.exitCode, warnings: gate.warnings, scenes });
    if (gate.exitCode !== 0 || gate.warnings.length !== 0 || scenes.length !== 1 ||
        scenes[0]?.[0] !== 'TRIGGER-SHARE-CADENCE' || scenes[0]?.[1] !== 'pass') {
      return simWorldFailure(`Policy gate did not pass the cadence scene: ${JSON.stringify({ exitCode: gate.exitCode, warnings: gate.warnings, scenes })}`);
    }
    return { ok: true };
  },
}];
