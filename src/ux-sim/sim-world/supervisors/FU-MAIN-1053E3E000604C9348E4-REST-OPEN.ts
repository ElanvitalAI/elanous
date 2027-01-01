import assert from 'node:assert/strict';
import { buildBoundedInterviewCard, runBoundedInterview } from '../../../graph-runner/app-build/bounded-interview.js';
import { interviewQuestionReply, interviewQuestionRequest } from '../../../graph-runner/app-build/interview-question-adapter.js';
import { ruleAnswers } from '../../../app-questions/questions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-1053E3E000604C9348E4-REST-OPEN',
  title: 'The public crowd choice reaches downstream decisions',
  async run(ctx) {
    const ask = 'Make a booking app';
    const card = buildBoundedInterviewCard({ ask, assumptions: [] });
    const concurrency = interviewQuestionRequest(card).questions.find(q => q.id === 'concurrency');
    assert.equal(concurrency?.visibleWhen?.audience, 'Everyone');
    const answer = async (audience: string, concurrency: string) => runBoundedInterview({
      ask, card, askUser: async () => interviewQuestionReply(card, { answers: { audience, concurrency } }),
    });
    const publicAnswer = await answer('Everyone', 'A sudden surge');
    assert.deepEqual(publicAnswer.selections, { audience: 'everyone', data: 'records', payments: 'no', availability: 'on', concurrency: 'surge' });
    assert.deepEqual(ruleAnswers(publicAnswer.selections), { audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
    const defaultAnswer = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'invalid' } }) });
    assert.equal(defaultAnswer.selections.concurrency, 'dozens');
    assert.equal(ruleAnswers(defaultAnswer.selections).crowd, 'tens');
    const privateAnswer = await answer('Only me', 'A sudden surge');
    assert.equal(privateAnswer.selections.concurrency, undefined);
    assert.equal(ruleAnswers(privateAnswer.selections).crowd, undefined);
    ctx.recorder.event('conditional-crowd.answers', { public: 'burst', invalid: 'tens', private: 'absent' });
    return { ok: true };
  },
}];
