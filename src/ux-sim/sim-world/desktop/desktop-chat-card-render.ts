import { createRequire } from 'node:module';
import { CHAT_CARD_CONTRACT, formatChatCard, type ChatCard, type PrStatusData } from '../../../domains/chat-card';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);

const card: ChatCard<PrStatusData> = {
  card: CHAT_CARD_CONTRACT, kind: 'pr-status', version: 1,
  data: { number: 42, title: 'Card simulation', url: 'https://github.com/example/repo/pull/42', state: 'open',
    head: { sha: '0123456789abcdef' }, stages: [
      { id: 'review', state: 'pass' }, { id: 'checks', state: 'pending' },
      { id: 'queue', state: 'skip' }, { id: 'merge', state: 'pending' },
    ], links: [{ label: 'link.pr', href: 'https://github.com/example/repo/pull/42' }] },
  source: { adapters: ['github'], at: '2026-12-09T20:40:00.000Z' }, actions: [],
};
function render(text: string): string {
  return renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'sim', role: 'assistant', text, timestamp: 0 } }));
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-CARD-RENDER', title: 'Chat card renders and invalid input falls back', async run(ctx) {
    const html = render(formatChatCard(card));
    const incomplete = { ...card, data: { number: 42, state: 'open' } };
    const invalid = render('```chat-card\n' + JSON.stringify(incomplete) + '\n```');
    const unknown = render('```chat-card\n' + JSON.stringify({ ...card, kind: 'unknown' }) + '\n```');
    const checks = {
      card: html.includes('data-elanous-chat-card="pr-status"') && html.includes('Card simulation'),
      stages: ['review', 'checks', 'queue', 'merge'].every(id => html.includes(`data-elanous-pr-stage="${id}"`)),
      link: html.includes('https://github.com/example/repo/pull/42'),
      invalid: invalid.includes('data-elanous-chat-card-reason=') && invalid.includes('&quot;number&quot;:42') && invalid.includes('language-chat-card'),
      unknown: unknown.includes('language-chat-card') && !unknown.includes('data-elanous-chat-card-reason='),
    };
    ctx.recorder.event('chat.card.render', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'chat card rendering mismatch', diff: JSON.stringify(checks) };
  },
}];
