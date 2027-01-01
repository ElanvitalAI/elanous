import type { ChatBlock } from './chat-message-types';

/** Freeze the live member snapshot at the user stop, even if the transport closes before the tool returns. */
export function stopTogetherCards(blocks: ChatBlock[] | undefined): ChatBlock[] | undefined {
  return blocks?.map(block => block.kind === 'together' && block.card.progressId && !block.card.stopped
    ? { ...block, card: { ...block.card, running: false, stopped: true, answer: '멈춤 · 여기까지', open: `끝까지 살펴보지 않았습니다.\n${block.card.open}` } }
    : block);
}
