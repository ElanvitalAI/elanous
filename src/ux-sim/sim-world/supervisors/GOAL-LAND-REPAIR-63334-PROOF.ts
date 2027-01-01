import { simWorldScenarios as appScenarios } from '../nexus/appw-question-card-four.js';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { interviewQuestionReply, interviewQuestionRequest } from '../../../graph-runner/app-build/interview-question-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63334-PROOF',
  title: 'Planning questions and the conditional audience choice work through the shipped path',
  async run(ctx) {
    const card = buildBoundedInterviewCard({ ask: 'Make a booking app', assumptions: [] });
    const conditional = card.conditionalQuestions?.[0];
    if (conditional?.question.id !== 'concurrency' || conditional.when.audience !== 'everyone') {
      return simWorldFailure('Concurrency must be conditional on the explicit Everyone choice');
    }
    const request = interviewQuestionRequest(card);
    const concurrency = request.questions.find(question => question.id === 'concurrency');
    if (concurrency?.visibleWhen?.audience !== 'Everyone') {
      return simWorldFailure('The question sheet must show concurrency only for Everyone');
    }
    const publicAnswer = await runBoundedInterview({ ask: 'Make a booking app', card, askUser: async () => interviewQuestionReply(card, { answers: { audience: 'Everyone', concurrency: 'A sudden surge' } }) });
    const privateAnswer = await runBoundedInterview({ ask: 'Make a booking app', card, askUser: async () => interviewQuestionReply(card, { answers: { audience: 'Only me', concurrency: 'A sudden surge' } }) });
    if (publicAnswer.selections.concurrency !== 'surge' || privateAnswer.resolvedAssumptions.some(a => a.statement.includes('at once'))) {
      return simWorldFailure('Only the public audience may supply the concurrency choice');
    }
    return await appScenarios[0]!.run(ctx);
  },
}];
