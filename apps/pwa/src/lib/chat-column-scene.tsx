// CHAT-INPUT-ALWAYS-IN-VIEW — the bottom of the chat column as the page lays it out: history, the work list, waiting lines, the message box.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatInput } from '../components/chat/ChatInput';
import { ChatQueueChips } from '../components/chat/ChatQueueChips';
import { DaemonProvider } from '../components/providers/DaemonProvider';
import type { ChatBlock } from './chat-message-types';

export function renderChatColumn(tools: number, waiting: number): string {
  const blocks: ChatBlock[] = Array.from({ length: tools }, (_, i) => ({ kind: 'tool_use', id: `t${i}`, name: 'feature_control', status: 'done', summary: 'feature_control' }));
  return renderToStaticMarkup(<div className="relative flex h-full flex-col">
    <div className="relative flex min-h-0 flex-1" data-history="" />
    <ChatQueueChips messages={[{ id: 'answer', role: 'assistant', text: '', timestamp: 1, blocks }]} onRemove={() => {}} onClear={() => {}}
      queue={Array.from({ length: waiting }, (_, id) => ({ id, text: `다음에 할 일 ${id}` })) as never} />
    <DaemonProvider><ChatInput onSubmit={() => {}} /></DaemonProvider>
  </div>);
}

/** The page's own style rules for exactly the classes in this markup. */
export async function chatColumnCss(html: string): Promise<string> {
  const { compile } = await import('@tailwindcss/node');
  const sheet = await compile('@import "tailwindcss";', { base: import.meta.dir, onDependency: () => {} });
  return sheet.build([...new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((found) => found[1]!.replaceAll('&amp;', '&').replaceAll('&gt;', '>').split(/\s+/)))]);
}
