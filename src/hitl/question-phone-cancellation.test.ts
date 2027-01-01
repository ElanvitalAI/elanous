import { expect, test } from 'bun:test';
import { requestQuestion } from './question.js';
import { createAppPhoneQuestionChannel } from '../nexus/api/hitl-phone-channel.js';

test('a competing answer withdraws the phone question it was asked with', async () => {
  const withdrawals: string[] = [], rings: string[] = [];
  const phone = createAppPhoneQuestionChannel({
    available: () => true,
    ring: prompt => { rings.push(prompt.requestId); },
    awaitConfirmation: async () => null,
    awaitQuestion: () => new Promise(() => {}),
    withdraw: id => { withdrawals.push(id); },
  });
  const result = await requestQuestion({
    request: { runId: 'question-run', questions: [{ question: 'Choose?', options: [{ label: 'one' }] }] } as never,
    channels: [phone, { name: 'page', ask: async () => ({ answers: { choice: 'one' } } as never), cancel: () => {} }],
  });
  expect(result.channel).toBe('page');
  expect(withdrawals).toEqual(rings);
  expect(rings).toHaveLength(1);
  expect(rings[0]).toContain('question-run');
});
