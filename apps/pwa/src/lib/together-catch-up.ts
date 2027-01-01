import type { ChatMessage } from './chat-message-types';

/** Reconcile only unambiguous, unfinished cards in a uniquely identified question turn.
 * The store does not record tool call IDs, so never guess between multiple cards or
 * repeated questions. Other live content and message identities remain untouched. */
export function catchUpTogether(shown: ChatMessage[], stored: ChatMessage[]): ChatMessage[] {
  const turns = (messages: ChatMessage[]) => {
    const result: Array<{ question: string; cards: Array<{ message: number; block: number }> }> = [];
    messages.forEach((message, index) => {
      if (message.role === 'user') result.push({ question: message.text, cards: [] });
      const turn = result[result.length - 1];
      if (turn && message.role === 'assistant') message.blocks?.forEach((block, i) => {
        if (block.kind === 'together') turn.cards.push({ message: index, block: i });
      });
    });
    return result;
  };
  const current = turns(shown), saved = turns(stored);
  let next = shown;
  for (const turn of current) {
    if (!turn.question.trim() || turn.cards.length !== 1 || current.filter(t => t.question === turn.question).length !== 1) continue;
    const matches = saved.filter(t => t.question === turn.question);
    if (matches.length !== 1 || matches[0]!.cards.length !== 1) continue;
    const here = turn.cards[0]!, there = matches[0]!.cards[0]!;
    const old = shown[here.message]?.blocks?.[here.block];
    const fresh = stored[there.message]?.blocks?.[there.block];
    if (old?.kind !== 'together' || !old.card.running || fresh?.kind !== 'together' || fresh.card.running) continue;
    if (next === shown) next = shown.slice();
    const message = next[here.message]!;
    const blocks = message.blocks!.slice();
    blocks[here.block] = fresh;
    next[here.message] = { ...message, blocks };
  }
  return next;
}
