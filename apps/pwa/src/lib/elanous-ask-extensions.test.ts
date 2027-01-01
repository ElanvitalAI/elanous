import { expect, test } from 'bun:test';
import { parseElanousAskRequestPayload } from './elanous-ask-extensions';

const questions = [{ id: 'tone', header: 'Tone', question: 'Which?', options: [{ label: 'Casual', description: 'Relaxed' }], recommendedIndex: 0 }];

test('preserves the recommended option and deadline at the PWA request entry', () => {
  const payload = { id: 'ask-1', request: { questions, expiresAt: '2026-12-29T20:00:00.000Z' } };
  expect(parseElanousAskRequestPayload(payload)).toEqual(payload);
});

test('rejects a non-string deadline without changing legacy requests', () => {
  expect(parseElanousAskRequestPayload({ id: 'ask-1', request: { questions, expiresAt: 42 } })).toBeNull();
  expect(parseElanousAskRequestPayload({ id: 'ask-1', request: { questions } })).toEqual({ id: 'ask-1', request: { questions } });
});
