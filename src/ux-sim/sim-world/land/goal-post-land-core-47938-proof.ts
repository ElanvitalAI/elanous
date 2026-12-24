import { simWorldScenarios as deskScenarios } from '../supervisors/gate-desk-mailbox-read.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-47938-PROOF',
  title: 'Gate desk replies reach TC and an independent requester',
  async run(ctx) {
    const tc = deskScenarios.find(s => s.id === 'GATE-DESK-MAILBOX-READ');
    const independent = deskScenarios.find(s => s.id === 'GATE-DESK-MAILBOX-READ-INDEPENDENT');
    if (!tc || !independent) return simWorldFailure('Both distinct mailbox scenarios must be registered', 'missing-scenario');
    const tcResult = await tc.run(ctx);
    const independentResult = await independent.run(ctx);
    ctx.recorder.event('mailbox.outcomes', { tcResult, independentResult });
    if (!tcResult.ok) return simWorldFailure(`TC scenario: ${JSON.stringify(tcResult)}`, 'tc-reply');
    if (!independentResult.ok) return simWorldFailure(`Independent scenario: ${JSON.stringify(independentResult)}`, 'independent-reply');
    return { ok: true };
  },
}];
