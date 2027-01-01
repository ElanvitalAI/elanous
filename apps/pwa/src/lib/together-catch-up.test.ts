import { describe, expect, it } from 'bun:test';
import { catchUpTogether } from './together-catch-up';
import type { ChatMessage } from './chat-message-types';
const card = (running: boolean) => ({ kind: 'together' as const, card: { running, answer: running ? 'pending' : 'answer', open: 'open', members: [{ name: '이름', role: '역할', words: '말', status: running ? 'working' as const : 'done' as const }] } });
const question = (text: string): ChatMessage => ({ id: text, role: 'user', text, timestamp: 1 });
const reply = (running: boolean): ChatMessage => ({ id: 'a', role: 'assistant', text: '', timestamp: 2, blocks: [card(running)] });

describe('stored together catch-up', () => {
  it('replaces only the unfinished card, and a second return is a no-op', () => {
    const shown = [question('q'), reply(true)];
    const result = catchUpTogether(shown, [question('q'), reply(false)]);
    expect(result[1]?.blocks?.[0]).toEqual(card(false));
    expect(result[1]?.id).toBe('a');
    expect(catchUpTogether(result, [question('q'), reply(false)])).toBe(result);
  });
  it('does not guess when a question or card is repeated', () => {
    const shown = [question('q'), reply(true), question('q'), reply(true)];
    expect(catchUpTogether(shown, [question('q'), reply(false)])).toBe(shown);
    const multi = [question('q'), { ...reply(true), blocks: [card(true), card(true)] }];
    expect(catchUpTogether(multi, [question('q'), reply(false)])).toBe(multi);
  });
});
