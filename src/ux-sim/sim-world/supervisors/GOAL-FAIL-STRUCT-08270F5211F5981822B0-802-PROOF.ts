import { proveFailStruct08270F5211F5981822B0_802 } from '../ops/fail-struct-08270f5211f5981822b0-802.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-08270F5211F5981822B0-802-PROOF',
  title: 'Prove the capability gap repair through the existing ops regression',
  async run(ctx) {
    try {
      const evidence = await proveFailStruct08270F5211F5981822B0_802(ctx.universeRoot, { repairEnabled: process.env.SIM_FAIL_STRUCT_802_DISABLE_REPAIR !== '1' });
      ctx.recorder.event('goal-fail-struct-802-proof', evidence);
      return { ok: true };
    } catch (error) {
      return simWorldFailure((error instanceof Error ? (error.stack ?? error.message) : String(error)).replace(/\s+/g, ' '));
    }
  },
}];
