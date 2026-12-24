import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatQueueChips } from '../components/chat/ChatQueueChips';
import type { ChatBlock } from './chat-message-types';

export function renderChatWork(blocks: ChatBlock[]): string {
  return renderToStaticMarkup(React.createElement(ChatQueueChips, {
    queue: [], onRemove: () => {}, onClear: () => {},
    messages: [{ id: 'answer', role: 'assistant', text: '', timestamp: 1, blocks }],
  }));
}
