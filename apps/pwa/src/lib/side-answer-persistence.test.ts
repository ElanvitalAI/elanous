import { afterEach, expect, test } from 'bun:test';
import { forgetPendingSideAnswer, rememberPendingSideAnswer, restorePendingSideAnswers } from './side-answer-persistence';

const answer = { id: 'side-1', role: 'assistant' as const, text: '곁질문 답', timestamp: 123 };

afterEach(() => { delete (globalThis as { window?: unknown }).window; });

test('restores a delayed inserted answer after reload and removes it once the server has it', () => {
  const values = new Map<string, string>();
  (globalThis as { window?: unknown }).window = { sessionStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } };
  rememberPendingSideAnswer('main', answer);
  expect(restorePendingSideAnswers('main', [])).toEqual([answer]);
  expect(restorePendingSideAnswers('main', [answer.text])).toEqual([]);
  forgetPendingSideAnswer('main', answer.text);
  expect(restorePendingSideAnswers('main', [])).toEqual([]);
});
