import { expect, test } from 'bun:test';
import { halfAnswerContinuation } from '../../apps/pwa/src/components/chat/half-answer-continuation.js';
import { toLLM } from './chat.js';

// Document the current boundary: Go on asks the model not to repeat a step,
// but the recovered tool metadata itself is not replayed to the model.
test('recovered tool details are not present in continuation history', () => {
  const prompt = halfAnswerContinuation([{ id: 'command-1', name: 'command', state: 'done' }]);
  const wire = toLLM([
    { role: 'assistant', content: 'half answer', ts: '2026-01-01T00:00:00.000Z', halfAnswer: { turnId: 'turn-1', tools: [{ id: 'command-1', name: 'command', state: 'done' }] } },
    { role: 'user', content: prompt, ts: '2026-01-01T00:00:01.000Z' },
  ]);
  expect(wire).toEqual([
    { role: 'assistant', content: 'half answer' },
    { role: 'user', content: 'Go on from where your last answer stopped. Do not repeat the step you already finished (command).' },
  ]);
  expect(JSON.stringify(wire)).not.toContain('command-1');
});
