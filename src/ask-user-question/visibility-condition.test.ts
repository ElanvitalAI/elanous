import { expect, test } from 'bun:test';
import { parseQuestionRequest } from './types.js';

const questions = [
  { id: 'audience', header: 'Audience', question: 'Who?', options: [{ label: 'Link', description: 'Link' }, { label: 'Everyone', description: 'Everyone' }] },
  { id: 'scale', header: 'Scale', question: 'How many?', options: [{ label: 'Dozens', description: 'Dozens' }, { label: 'Surge', description: 'Surge' }], visibleWhen: { audience: 'Everyone' } },
];

test('question parser preserves a valid conditional question and rejects unknown references', () => {
  const parsed = parseQuestionRequest({ questions });
  expect(parsed.ok && parsed.req.questions[1]?.visibleWhen).toEqual({ audience: 'Everyone' });
  const invalid = parseQuestionRequest({ questions: [questions[0], { ...questions[1], visibleWhen: { audience: 'Missing' } }] });
  expect(invalid.ok).toBe(false);
});
