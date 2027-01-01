import { expect, test } from 'bun:test';
import { buildBoundedInterviewCard, runBoundedInterview } from '../graph-runner/app-build/bounded-interview.js';
import { ruleAnswers } from './questions.js';

test('public audience retains the conditional crowd answer for downstream decisions', async () => {
  const ask = '예약 앱 하나 만들어 줘';
  const card = buildBoundedInterviewCard({ ask, assumptions: [] });
  const result = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) });
  expect(result.selections).toEqual({ audience: 'everyone', data: 'records', payments: 'no', availability: 'on', concurrency: 'surge' });
  expect(ruleAnswers(result.selections)).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
});

test('conditional selection defaults only when its parent matches', async () => {
  const ask = '예약 앱 하나 만들어 줘';
  const card = buildBoundedInterviewCard({ ask, assumptions: [] });
  const publicResult = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'invalid' } }) });
  expect(publicResult.selections.concurrency).toBe('dozens');
  expect(ruleAnswers(publicResult.selections).crowd).toBe('tens');
  const linkResult = await runBoundedInterview({ ask, card, askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', concurrency: 'surge' } }) });
  expect(linkResult.selections.concurrency).toBeUndefined();
  expect(ruleAnswers(linkResult.selections).crowd).toBeUndefined();
});
