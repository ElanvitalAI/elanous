import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { simWorldScenarios as rubricScenarios } from '../nexus/appw-rubric-has-a-caller.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65140-PROOF',
  title: 'Architecture review and current interview assumptions',
  async run(ctx) {
    const ask = 'Build a list app';
    const card = buildBoundedInterviewCard({ ask, assumptions: [] });
    const interview = await runBoundedInterview({ ask, card, skip: true });
    const expected = [
      { source: 'assumed', statement: 'assumed: Who will use it? -> People with the link' },
      { source: 'assumed', statement: 'assumed: What will it store? -> Ordinary records such as bookings and lists' },
      { source: 'assumed', statement: 'assumed: Will it take payments? -> No' },
      { source: 'assumed', statement: 'assumed: Must it be available while the computer is off? -> Only while the computer is on' },
    ];
    if (interview.outcome !== 'skip' || JSON.stringify(interview.resolvedAssumptions) !== JSON.stringify(expected)) {
      return simWorldFailure(`Expected skipped interview assumptions ${JSON.stringify(expected)}; observed ${JSON.stringify(interview)}`);
    }
    const rubric = rubricScenarios.find(scenario => scenario.id === 'APPW-RUBRIC-HAS-A-CALLER');
    if (!rubric) return simWorldFailure('Expected the app-build rubric scenario; observed missing scenario');
    return rubric.run(ctx);
  },
}];
