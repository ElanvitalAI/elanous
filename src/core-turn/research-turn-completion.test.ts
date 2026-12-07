import { expect, test } from 'bun:test';
import { completionWithFinalText, type TurnCompletion } from './research-turn-completion.js';

test('synthesis appends a final answer after a tool-only assistant and its result', () => {
  const messages: TurnCompletion = [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'search', name: 'Search', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'search', content: 'Source evidence' }] },
  ];

  expect(completionWithFinalText(messages, 'Grounded answer')).toEqual([
    ...messages,
    { role: 'assistant', content: 'Grounded answer', phase: 'final_answer' },
  ]);
  expect(messages).toHaveLength(2);
});
