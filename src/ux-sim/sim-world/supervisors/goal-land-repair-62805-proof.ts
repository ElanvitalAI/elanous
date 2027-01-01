import { simWorldScenarios as lostMember } from '../fleet/SIX-WAYS-A-LOST-MEMBER-IS-NOT-AN-ANSWER.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62805-PROOF',
  title: 'Lost members and the injected launch door both work',
  async run(ctx) {
    let launches = 0;
    const result = await dispatchWorkTogether(
      { way: 'sequential', question: 'Deliver the answer', stages: ['first'], why: 'person-chose' },
      { surface: 'chat', agentDepth: 0 },
      { async launch() { launches++; return { ok: true, output: 'injected answer' }; } },
    );
    if (!result.ok || launches !== 1 || !('record' in result) || result.record?.endReason !== 'done') {
      return simWorldFailure(`Injected launch failed: ${JSON.stringify({ result, launches })}`);
    }
    return lostMember[0]!.run(ctx);
  },
}];
