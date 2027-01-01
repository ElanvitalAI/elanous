import { expect, test } from 'bun:test';
import { buildBoundedInterviewCard, runBoundedInterview } from './bounded-interview.js';
import { interviewQuestionReply, interviewQuestionRequest } from './interview-question-adapter.js';
import { coerceAskResult } from '../../acp/ask-extensions.js';

test('agent answers cannot be sealed as person choices', async () => {
  const card = buildBoundedInterviewCard({ ask: 'Make a booking app', assumptions: [] });
  const result = await runBoundedInterview({ ask: 'Make a booking app', card, askUser: async () =>
    interviewQuestionReply(card, { answeredBy: 'agent', answers: { audience: 'Everyone', concurrency: 'A sudden surge' } }) });
  expect(result.resolvedAssumptions.some(a => a.source === 'user')).toBe(false);
  expect(result.selections.concurrency).toBeUndefined();
});

test('card transport preserves assumptions and returns explicit edits and recommended acceptance', () => {
  const card = buildBoundedInterviewCard({ ask: 'Make a booking app', assumptions: [{ statement: 'assumed: Korean UI', source: 'assumed' }] });
  const request = interviewQuestionRequest(card);
  expect(request.appInterview).toEqual(card);
  expect(interviewQuestionReply(card, coerceAskResult({ answers: {}, interviewReply: { kind: 'accept-recommended' } }))).toEqual({ kind: 'accept-recommended' });
  expect(interviewQuestionReply(card, coerceAskResult({ answers: {}, answeredBy: 'agent', interviewReply: { kind: 'accept-recommended' } }))).toEqual({ kind: 'accept-recommended' });
  expect(coerceAskResult({ answers: {}, interviewReply: { kind: 'answered', selectedOptions: { a: 5 } } }).interviewReply).toBeUndefined();
  expect(interviewQuestionReply(card, { answers: {}, interviewReply: { kind: 'answered', selectedOptions: { audience: 'self' }, editedAssumptions: { a1: 'English UI' } } })).toEqual({ kind: 'answered', selectedOptions: { audience: 'self' }, editedAssumptions: { a1: 'English UI' } });
});

test('explicit card choices reach planning through the ACP result', async () => {
  const card = buildBoundedInterviewCard({ ask: 'Make a booking app', assumptions: [] });
  const selectedOptions = Object.fromEntries(card.questions.map(question => [question.id, question.options.find(option => option.id !== question.recommendedOptionId)!.id]));
  const result = await runBoundedInterview({ ask: 'Make a booking app', card, askUser: async () => interviewQuestionReply(card, coerceAskResult({ answers: {}, interviewReply: { kind: 'answered', selectedOptions } })) });
  for (const [id, selected] of Object.entries(selectedOptions)) expect(result.selections[id]).toBe(selected);
});

test('card transport preserves recommendations and maps only visible human choices', () => {
  const card = buildBoundedInterviewCard({ ask: 'Make a booking app', assumptions: [] });
  const request = interviewQuestionRequest(card);
  expect(request.questions.map(q => q.id)).toEqual(['audience', 'data', 'payments', 'availability', 'concurrency']);
  expect(request.questions.map(q => q.recommendedIndex)).toEqual([1, 1, 0, 0, 0]);
  expect(request.questions[4]?.visibleWhen).toEqual({ audience: 'Everyone' });
  expect(interviewQuestionReply(card, { answers: { audience: 'Everyone', concurrency: 'A sudden surge' } })).toEqual({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } });
  expect(interviewQuestionReply(card, { answers: { audience: 'Only me', concurrency: 'A sudden surge' } })).toEqual({ kind: 'answered', selectedOptions: { audience: 'self' } });
  expect(interviewQuestionReply(card, { answers: {}, cancelled: true })).toEqual({ kind: 'skip' });
  expect(interviewQuestionReply(card, { answers: { audience: 'unknown' } })).toEqual({ kind: 'answered', selectedOptions: {} });
});
