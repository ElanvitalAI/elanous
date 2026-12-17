import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { ChatCard, PrStatusData } from '../../../domains/chat-card';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);

const card: ChatCard<PrStatusData> = {
  card: 'chat-card@1', kind: 'pr-status', version: 1,
  data: { number: 42, title: 'Card simulation', url: 'https://github.com/example/repo/pull/42', state: 'open',
    head: { sha: '0123456789abcdef' }, stages: [
      { id: 'review', state: 'pass' }, { id: 'checks', state: 'pending' },
      { id: 'queue', state: 'skip' }, { id: 'merge', state: 'pending' },
    ], links: [{ label: 'link.pr', href: 'https://github.com/example/repo/pull/42' }] },
  source: { adapters: ['github'], at: '2026-12-09T20:40:00.000Z' }, actions: [],
};
function render(raw: string): DocumentFragment {
  const text = 'PR update:\n\n```chat-card\n' + raw + '\n```';
  return JSDOM.fragment(renderToStaticMarkup(createElement(ChatMessageView, {
    message: { id: 'sim', role: 'assistant', text, timestamp: 0 },
  })));
}

function preservesCode(raw: string, reason?: string): boolean {
  const answer = render(raw);
  const blocks = answer.querySelectorAll('pre > code.language-chat-card');
  const reasons = answer.querySelectorAll('[data-elanous-chat-card-reason]');
  return !answer.querySelector('[data-elanous-chat-card]')
    && blocks.length === 1 && blocks[0]?.textContent === raw + '\n'
    && (reason === undefined ? reasons.length === 0 : reasons.length === 1 && reasons[0]?.textContent === reason);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-CARD-RENDER', title: 'Desktop chat renders one PR card and preserves invalid fences', async run(ctx) {
    const answer = render(JSON.stringify(card));
    const cards = answer.querySelectorAll('[data-elanous-chat-card]');
    const pr = cards[0];
    const incomplete = { ...card, data: { ...card.data, title: undefined } };
    const checks = {
      card: cards.length === 1 && pr?.getAttribute('data-elanous-chat-card') === 'pr-status'
        && !answer.querySelector('code.language-chat-card, [data-elanous-chat-card-reason]'),
      titleAndLink: pr?.querySelector('a[href="https://github.com/example/repo/pull/42"]')?.textContent === '#42 Card simulation',
      status: pr?.querySelector('span')?.textContent === 'open',
      stages: ['review', 'checks', 'queue', 'merge'].every(id => pr?.querySelector(`[data-elanous-pr-stage="${id}"]`)),
      invalid: preservesCode(JSON.stringify(incomplete), 'Invalid chat-card: data.title'),
      unknown: preservesCode(JSON.stringify({ ...card, kind: 'unknown' })),
      malformed: preservesCode('{broken', 'Invalid chat-card: invalid JSON'),
    };
    ctx.recorder.event('chat.card.render', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'chat card rendering mismatch', diff: JSON.stringify(checks) };
  },
}];
