import { describe, expect, it } from 'bun:test';
import { togetherCardFromResult } from './together-card';
import { pushToolCards } from './chat-runtime';
import { applyFeedbackEnvelope } from './feedback-block-accumulator';

describe('togetherCardFromResult', () => {
  it('keeps a finished debate with no unresolved points', () => {
    const result = { together: { answer: 'Final answer', open: '', members: [{ name: 'Mina', role: 'Chair', status: 'done', words: 'Mina position' }] } };
    expect(togetherCardFromResult('work_together', result)?.open).toBe('');
  });
  const result = {
    together: {
      answer: 'Use the smaller launch.',
      open: 'The final date is still open.',
      members: [
        { name: 'Mina', role: 'researcher', words: 'The data favors a smaller launch.', status: 'done' },
        { name: 'Joon', role: 'reviewer', words: 'I need one more customer interview.', status: 'waiting' },
      ],
    },
  };

  it('accepts a valid result without exposing wire names', () => {
    expect(togetherCardFromResult('work_together', result)).toEqual({
      answer: 'Use the smaller launch.',
      open: 'The final date is still open.',
      members: [
        { name: 'Mina', role: 'researcher', words: 'The data favors a smaller launch.', status: 'done' },
        { name: 'Joon', role: 'reviewer', words: 'I need one more customer interview.', status: 'waiting' },
      ],
      running: true,
    });
  });

  it('keeps a missing member visible and still returns the answer', () => {
    const card = togetherCardFromResult('work_together', { together: { ...result.together, members: [{ name: 'Mina', role: 'researcher', words: '', status: 'missing' }] } });
    expect(card?.answer).toBe('Use the smaller launch.');
    expect(card?.members[0]).toEqual({ name: 'Mina', role: 'researcher', words: '', status: 'missing' });
  });

  it('keeps both a stopped state and the round from a result', () => {
    const card = togetherCardFromResult('work_together', { together: { answer: 'Stopped', open: 'Not checked', members: [], stopped: true, round: 3 } });
    expect(card).toEqual({ answer: 'Stopped', open: 'Not checked', members: [], running: false, stopped: true, round: 3 });
  });

  it('rejects malformed results and other tools', () => {
    expect(togetherCardFromResult('work_together', { together: { answer: 'x', open: 'y', members: [{ name: 'Mina' }] } })).toBeNull();
    expect(togetherCardFromResult('other_tool', result)).toBeNull();
  });

  it('keeps progress and stopped results scoped to their tool call', () => {
    const blocks: import('./chat-message-types').ChatBlock[] = [
      { kind: 'together', toolCallId: 'a', card: { answer: '', open: '', members: [], running: true } },
      { kind: 'together', toolCallId: 'b', card: { answer: '', open: '', members: [], running: true } },
    ];
    const progress = { envelopeVersion: 1 as const, sessionId: 'session', blockId: 'progress-a', parentToolCallId: 'a', kind: 'union.progress' as const, phase: 'update' as const, emittedAt: 0, seq: 1, payload: { members: [{ name: 'Mina', words: 'Kept' }], open: [] }, asciiFallback: [] };
    expect(applyFeedbackEnvelope(blocks, progress)).toBe('applied');
    expect(applyFeedbackEnvelope(blocks, progress)).toBe('unhandled');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ toolCallId: 'a', card: { members: [{ words: 'Kept' }] } });
    pushToolCards(blocks, { together: { answer: 'Stopped', open: 'Not checked', members: [], stopped: true } }, 'work_together', 'a');
    expect(blocks[0]).toMatchObject({ toolCallId: 'a', card: { answer: 'Stopped', stopped: true } });
    expect(blocks[1]).toMatchObject({ toolCallId: 'b', card: { running: true } });
    expect(applyFeedbackEnvelope(blocks, { ...progress, seq: 2 })).toBe('unhandled');
    expect(blocks[0]).toMatchObject({ card: { answer: 'Stopped' } });
  });

  it('adds one card through the runtime push line and ignores malformed output', () => {
    const blocks: import('./chat-message-types').ChatBlock[] = [];
    expect(pushToolCards(blocks, result, 'work_together')).toBe(true);
    expect(blocks.filter(block => block.kind === 'together')).toHaveLength(1);
    const finished = { together: { ...result.together, answer: 'Finished', members: result.together.members.map(member => ({ ...member, status: 'done' })) } };
    pushToolCards(blocks, finished, 'work_together');
    const cards = blocks.filter(block => block.kind === 'together');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ card: { answer: 'Finished', running: false } });
    pushToolCards(blocks, result, 'work_together');
    expect(blocks.find(block => block.kind === 'together')).toMatchObject({ card: { answer: 'Finished', running: false } });
    expect(pushToolCards([], { together: { answer: 'x' } }, 'work_together')).toBe(false);
  });
});
