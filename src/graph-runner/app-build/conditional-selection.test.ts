import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { buildBoundedInterviewCard, runBoundedInterview } from './bounded-interview.js';
import { questionSet } from '../../app-questions/questions.js';

const ask = 'Build a booking app';
// Exercise a persisted legacy card while loading its question IDs from this checkout's policy.
const card = () => {
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = resolve(import.meta.dir, '../../..');
  try {
    const legacy = questionSet(ask);
    const base = buildBoundedInterviewCard({ ask, assumptions: [], questions: legacy.questions });
    const conditionalQuestions = legacy.conditional.map(question => ({
      question: { ...question, prompt: 'How many people at once?', options: question.options.map(option => option.id === 'burst' ? { ...option, label: 'A sudden rush' } : option) },
      when: { [question.when!.question]: question.when!.option },
    }));
    return { ...base, conditionalQuestions };
  }
  finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
  }
};

test('uses this checkout policy without changing the inherited runtime root', () => {
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  process.env.ELANOUS_RUNTIME_ROOT = resolve(import.meta.dir, 'not-a-runtime-root');
  try {
    expect(card().questions.map(question => question.id)).toEqual(['audience', 'storage', 'money', 'availability']);
    expect(process.env.ELANOUS_RUNTIME_ROOT).toBe(resolve(import.meta.dir, 'not-a-runtime-root'));
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
  }
});

test('empty or unknown interview replies are not accepted as recommended answers', async () => {
  for (const invalid of [null, undefined, {}, { kind: 'unknown' }]) {
    await expect(runBoundedInterview({ ask, card: card(),
      askUser: async () => invalid as never })).rejects.toThrow('Invalid interview reply');
  }
});

test('active conditional answers reach the planning selections and inactive answers do not', async () => {
  const answered = await runBoundedInterview({ ask, card: card(), askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public', crowd: 'burst' } }) });
  expect(answered.selections).toEqual({ audience: 'public', storage: 'records', money: 'no', availability: 'while-on', crowd: 'burst' });
  expect(answered.resolvedAssumptions).toContainEqual({ source: 'user', statement: 'user: How many people at once? -> A sudden rush' });
  const inactive = await runBoundedInterview({ ask, card: card(), askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'link', crowd: 'burst' } }) });
  expect(inactive.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
  expect(inactive.resolvedAssumptions.some(item => item.statement.includes('How many people at once?'))).toBe(false);
  const invalid = await runBoundedInterview({ ask, card: card(), askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'public', crowd: 'unknown' } }) });
  expect(invalid.selections.crowd).toBe('tens');
  const fixtureWait = 5;
  const timeout = await runBoundedInterview({ ask, card: card(), timeoutMs: fixtureWait, askUser: () => new Promise(() => {}) });
  expect(timeout.outcome).toBe('timeout');
  expect(timeout.selections).toEqual({ audience: 'link', storage: 'records', money: 'no', availability: 'while-on' });
});
