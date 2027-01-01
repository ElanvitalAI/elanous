import { expect, test } from 'bun:test';
import { applyFeedbackEnvelope } from './feedback-block-accumulator';
import { stopTogetherCards } from './together-stop';
import { togetherSummaryRequest } from './together-card';
import type { ChatBlock } from './chat-message-types';

test('live named words freeze on stop and become the summary request', () => {
  const blocks: ChatBlock[] = [];
  const env = { envelopeVersion: 1 as const, sessionId: 's', blockId: 'u', kind: 'union.progress' as const, phase: 'update' as const, emittedAt: 1, seq: 1, asciiFallback: [], payload: { members: [{ name: 'Alice', words: 'A checked' }, { name: 'Bob', words: 'B open' }] } };
  expect(applyFeedbackEnvelope(blocks, env)).toBe('applied');
  const stopped = stopTogetherCards(blocks)!;
  const card = stopped[0];
  expect(card?.kind).toBe('together');
  if (card?.kind !== 'together') throw new Error('expected together card');
  expect(card.card.stopped).toBe(true);
  expect(card.card.running).toBe(false);
  expect(togetherSummaryRequest(card.card)).toContain('Alice: A checked\nBob: B open');
  expect(stopTogetherCards(stopped)).toEqual(stopped);
  expect(applyFeedbackEnvelope(stopped, { ...env, seq: 2, payload: { members: [{ name: 'Late', words: 'too late' }] } })).toBe('unhandled');
  expect(stopped[0]).toEqual(card);
});
