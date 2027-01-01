import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TurnWork } from '../components/chat/TurnWork';
import type { ChatBlock } from './chat-message-types';

export function renderChatWork(blocks: ChatBlock[]): string {
  return renderToStaticMarkup(React.createElement(TurnWork, { turn: [{ id: 'answer', role: 'assistant', text: '', timestamp: 1, blocks }] }));
}
