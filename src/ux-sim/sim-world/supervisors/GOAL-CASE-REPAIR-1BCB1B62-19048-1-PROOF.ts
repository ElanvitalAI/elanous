import assert from 'node:assert/strict';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios as memberCreditScenarios } from './LIVE-EYES-MEMBER-CREDITS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-1BCB1B62-19048-1-PROOF',
  title: 'supervisors/LIVE-EYES-MEMBER-CREDITS is registered by exact ID and exercises the member credit boundary',
  async run(ctx) {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    const ids = pack.scenarios.map((row) => row.id);
    assert.ok(ids.includes('LIVE-EYES-MEMBER-CREDITS'), 'C1 expected supervisors/LIVE-EYES-MEMBER-CREDITS to be registered');
    assert.ok(ids.includes('GOAL-FU-RECOVERY-1BCB1B62166F7822E914-19048-PROOF'), 'preservation expected recovery proof to remain registered');
    return memberCreditScenarios[0]!.run(ctx);
  },
}];
