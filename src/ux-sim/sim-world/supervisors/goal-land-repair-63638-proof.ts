import { simWorldScenarios as original } from './goal-shared-red-c5555bbe1b1f35322a0cd016-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63638-PROOF',
  title: 'Queued cancellation proof runs under an inherited worker depth',
  async run(ctx) {
    const previous = process.env.ELANOUS_SUBAGENT_DEPTH;
    process.env.ELANOUS_SUBAGENT_DEPTH = '1';
    try {
      const result = await original[0]!.run(ctx);
      if (!result.ok) return result;
      if (process.env.ELANOUS_SUBAGENT_DEPTH !== '1') return simWorldFailure('inherited depth was not restored');
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
      else process.env.ELANOUS_SUBAGENT_DEPTH = previous;
    }
  },
}];
