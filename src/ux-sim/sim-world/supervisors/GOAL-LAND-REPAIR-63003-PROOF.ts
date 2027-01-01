import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63003-PROOF',
  title: 'Interview reasons and human edits remain attached to the correct assumptions',
  async run() {
    const ask = 'Build a calendar only for me';
    const card = buildBoundedInterviewCard({ ask, assumptions: [
      { statement: 'Form: file', source: 'assumed', why: 'One file holds records.', leaveWhen: 'More computers must write.' },
    ] });
    const first = card.assumptions[0];
    if (first?.why !== 'One file holds records.' || first.leaveWhen !== 'More computers must write.') {
      return simWorldFailure('The assumption must retain its reason and change condition');
    }
    const answer = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', editedAssumptions: { a1: 'Use a shared database' } }) });
    const edited = answer.card.assumptions[0];
    if (answer.outcome !== 'answered' || edited?.statement !== 'user: Use a shared database' || edited.source !== 'user' || edited.why !== undefined || edited.leaveWhen !== undefined || answer.selections.audience !== 'self' || answer.selectionSources.audience !== 'user') {
      return simWorldFailure('A human edit must replace the assumed reason while preserving the explicit audience');
    }
    return { ok: true };
  },
}];
